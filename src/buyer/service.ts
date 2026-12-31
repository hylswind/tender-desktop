import { Account } from "../app/account.ts";
import type { AccountState, User } from "../app/account.ts";
import { AppError } from "../app/errors.ts";
import { mayHaveSucceeded } from "../app/operator.ts";
import * as p from "../protocol/index.ts";
import { DAY, MAX_DAYS, RETENTION } from "../shared.ts";

/** The only way the app finds its requests again, because the service cannot tell who owns one. */
interface SavedRequest {
  request_id: string;
  read_token: string;
  /**
   * What stays readable after the service has deleted the request: its text and
   * the chosen tenders. Missing until the service has returned the request, and
   * in data and backups of versions that did not keep it.
   */
  copy?: MyRequest;
}

interface BuyerData {
  requests: SavedRequest[];
}

export interface Draft {
  title: string;
  description: string;
  tags: string[];
  days: number;
}

export interface ReceivedTender {
  id: string;
  email: string;
  price: string;
  currency: string;
  message: string;
  createdAt: number;
  chosen: boolean;
}

export interface MyRequest {
  id: string;
  title: string;
  description: string;
  tags: string[];
  createdAt: number;
  expiresAt: number;
  /** Oldest first. */
  tenders: ReceivedTender[];
}

export interface BuyerState extends AccountState {
  /** Requests on the platform, newest first. */
  requests: MyRequest[];
  /** Saved copies of requests whose choosing time has ended, the last ended first. They hold only the chosen tenders. */
  past: MyRequest[];
}

export class BuyerService extends Account<BuyerData> {
  protected readonly role = p.ROLE_BUYER;
  protected readonly appName = "buyer";
  #requests = new Map<string, MyRequest>();
  /** Requests that the service no longer has. They are not asked for again until the next start. */
  #gone = new Set<string>();
  /** A request whose publishing may or may not have worked. Trying again sends the same ID, so it cannot be published twice. */
  #unsure: { content: string; saved: SavedRequest } | null = null;
  /** Whether a copy has changed since the last successful save. */
  #copiesChanged = false;

  protected emptyData = (): BuyerData => ({ requests: [] });

  protected mergeData(restored: BuyerData, current: BuyerData): BuyerData {
    const known = new Map(current.requests.map((r) => [r.request_id, r]));
    const requests = restored.requests.map((r) => {
      const copy = mergeCopies(known.get(r.request_id)?.copy, r.copy);
      known.delete(r.request_id);
      return copy ? { ...r, copy } : r;
    });
    return { requests: [...requests, ...known.values()] };
  }

  protected resetView(): void {
    this.#requests.clear();
    this.#gone.clear();
    this.#unsure = null;
    this.#copiesChanged = false;
  }

  state(): BuyerState {
    // Reversed first, because times are whole seconds and equal ones keep their order.
    const requests = [...this.#requests.values()].reverse().sort((a, b) => b.createdAt - a.createdAt);
    const saved = this.user?.data.requests ?? [];
    const past = saved.flatMap((s) => (s.copy && this.#isPast(s) ? [s.copy] : [])).sort((a, b) => b.expiresAt - a.expiresAt);
    const pastIds = new Set(past.map((r) => r.id));
    return { ...this.accountState(), requests: requests.filter((r) => !pastIds.has(r.id)), past };
  }

  #isPast(saved: SavedRequest): boolean {
    return this.#gone.has(saved.request_id) || (!!saved.copy && this.now() >= saved.copy.expiresAt + RETENTION);
  }

  // --- Copies ---

  #keep(saved: SavedRequest, request: MyRequest): void {
    const copy = mergeCopies(saved.copy, { ...request, tenders: request.tenders.filter((t) => t.chosen) });
    if (JSON.stringify(copy) === JSON.stringify(saved.copy)) return;
    saved.copy = copy!;
    this.#copiesChanged = true;
  }

  async #saveCopies(): Promise<void> {
    if (!this.#copiesChanged) return;
    this.#copiesChanged = false;
    try {
      await this.save();
    } catch (error) {
      this.#copiesChanged = true; // The next refresh tries again.
      throw error;
    }
  }

  // --- Reading ---

  protected async fetchAll(user: User<BuyerData>): Promise<void> {
    let failure: unknown = null;
    for (const saved of [...user.data.requests]) {
      if (this.#isPast(saved)) continue;
      try {
        const request = await this.#fetchRequest(user, saved);
        if (this.user !== user) return;
        this.#requests.set(request.id, request);
        this.#keep(saved, request);
      } catch (error) {
        if (this.user !== user) return;
        if (error instanceof AppError && error.code === "not_found") {
          const known = this.#requests.get(saved.request_id) ?? saved.copy;
          if (!known || this.now() >= known.expiresAt) {
            this.#requests.delete(saved.request_id);
            if (this.#unsure?.saved !== saved) this.#gone.add(saved.request_id);
            continue;
          }
          // The service must still have it, so keep what was loaded before.
          this.#requests.set(saved.request_id, known);
        }
        failure = error;
        if (error instanceof AppError && error.code === "network") break;
      }
    }
    await this.#saveCopies();
    if (failure) throw failure;
  }

  async #fetchRequest(user: User<BuyerData>, saved: SavedRequest): Promise<MyRequest> {
    const answer = await this.operator.readTenders(saved.request_id, saved.read_token);
    let request: p.RequestPublic;
    try {
      request = p.verifyRequest(this.signingKey, answer.request);
      if (request.request_id !== saved.request_id) throw new Error("another request");
    } catch (cause) {
      throw new AppError("unverified", { cause });
    }

    const chosen = new Set<string>();
    for (const record of answer.awards) {
      try {
        const award = p.verifyAward(this.signingKey, record);
        if (award.request_id === saved.request_id) chosen.add(award.tender_id);
      } catch {
        // A record that fails its checks is discarded.
      }
    }
    const tenders = new Map<string, ReceivedTender>();
    for (const record of answer.tenders) {
      try {
        const tender = p.verifyTender(this.signingKey, record);
        if (tender.request_id !== saved.request_id) continue;
        const content = p.openTenderAsBuyer(user.keys, tender, record.sealed_for_buyer!);
        tenders.set(tender.tender_id, {
          id: tender.tender_id,
          email: content.seller_email,
          price: content.price,
          currency: content.currency,
          message: content.message,
          createdAt: tender.created_at,
          chosen: chosen.has(tender.tender_id),
        });
      } catch {
        // A record that fails its checks is discarded.
      }
    }
    return { ...describeRequest(request), tenders: [...tenders.values()] };
  }

  // --- Publishing ---

  async publish(draft: Draft): Promise<string> {
    const user = this.requireUser();
    const { title, description, tags, days } = draft;
    const validDays = Number.isInteger(days) && days >= 1 && days <= MAX_DAYS;
    if (!p.isValidTitle(title) || !p.isValidDescription(description) || !p.isValidTags(tags) || !validDays) {
      throw new AppError("bad_params");
    }

    const content = JSON.stringify([title, description, tags, days]);
    const resending = this.#unsure?.content === content;
    let saved: SavedRequest;
    if (resending) {
      saved = this.#unsure!.saved;
    } else {
      // Saved before it is sent, so that a lost answer cannot lose the request.
      saved = { request_id: p.newId(), read_token: p.newReadToken().token };
      user.data.requests.push(saved);
      try {
        await this.save();
      } catch (error) {
        this.#forget(user, saved);
        throw error;
      }
      this.#unsure = { content, saved };
    }

    try {
      const params = { request_id: saved.request_id, title, description, tags, expires_at: this.now() + days * DAY };
      const call = p.sealSigned(this.kemKey, "create_request", params, user.keys, user.certificate);
      const outer = { read_token_hash: p.encodeBytes(p.sha256(p.decodeBytes(saved.read_token))) };
      const result = await this.operator.send("create_request", outer, call);
      const request = p.verifyRequest(this.signingKey, result.request);
      if (this.user === user) {
        const published = { ...describeRequest(request), tenders: [] };
        this.#requests.set(saved.request_id, published);
        this.#keep(saved, published);
        // It is published either way. The refresh below saves again and reports a problem.
        await this.#saveCopies().catch(() => {});
      }
    } catch (error) {
      // An earlier attempt got through although its answer was lost.
      const published = resending && error instanceof AppError && error.code === "conflict";
      if (!published) {
        if (mayHaveSucceeded(error)) throw new AppError("publish_unsure", { cause: error });
        this.#unsure = null;
        this.#forget(user, saved);
        await this.save();
        throw error;
      }
      await this.refresh();
      if (!this.#requests.has(saved.request_id)) throw new AppError("publish_unsure", { cause: error });
    }
    this.#unsure = null;
    this.onChange();
    void this.refresh();
    return saved.request_id;
  }

  #forget(user: User<BuyerData>, saved: SavedRequest): void {
    user.data.requests = user.data.requests.filter((r) => r !== saved);
  }

  // --- Choosing ---

  async award(requestId: string, tenderIds: string[]): Promise<void> {
    const user = this.requireUser();
    const request = this.#requests.get(requestId);
    const tenders = request?.tenders ?? [];
    const open = tenders.filter((t) => tenderIds.includes(t.id) && !t.chosen).map((t) => t.id);
    if (!open.length || open.length !== tenderIds.length) throw new AppError("tender_mismatch");
    try {
      for (let i = 0; i < open.length; i += p.MAX_AWARD_BATCH) {
        const params = { request_id: requestId, tender_ids: open.slice(i, i + p.MAX_AWARD_BATCH) };
        const call = p.sealSigned(this.kemKey, "award", params, user.keys, user.certificate);
        await this.operator.send("award", params, call);
        for (const tender of tenders) if (params.tender_ids.includes(tender.id)) tender.chosen = true;
      }
    } catch (error) {
      if (!mayHaveSucceeded(error)) throw error;
      throw new AppError("award_unsure", { cause: error });
    } finally {
      const saved = user.data.requests.find((r) => r.request_id === requestId);
      if (this.user === user && saved && request) {
        this.#keep(saved, request);
        await this.#saveCopies().catch(() => {}); // As after publishing.
      }
      this.onChange();
      void this.refresh();
    }
  }
}

/** Prefers `newer`, and keeps a chosen tender that only `older` has, because a choice is final. */
function mergeCopies(older: MyRequest | undefined, newer: MyRequest | undefined): MyRequest | undefined {
  if (!older || !newer) return newer ?? older;
  const known = new Set(newer.tenders.map((t) => t.id));
  return { ...newer, tenders: [...newer.tenders, ...older.tenders.filter((t) => !known.has(t.id))] };
}

const describeRequest = (r: p.RequestPublic) => ({
  id: r.request_id,
  title: r.title,
  description: r.description,
  tags: r.tags,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});
