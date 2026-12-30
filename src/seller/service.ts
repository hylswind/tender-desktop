import { Account } from "../app/account.ts";
import type { AccountState, User } from "../app/account.ts";
import { AppError } from "../app/errors.ts";
import { mayHaveSucceeded } from "../app/operator.ts";
import type { SearchQuery } from "../app/operator.ts";
import * as p from "../protocol/index.ts";
import { RETENTION } from "../shared.ts";

export interface OpenRequest {
  id: string;
  title: string;
  description: string;
  tags: string[];
  createdAt: number;
  expiresAt: number;
}

export interface NewTender {
  requestId: string;
  price: string;
  currency: string;
  message: string;
}

export interface MyTender {
  id: string;
  request: OpenRequest;
  price: string;
  currency: string;
  message: string;
  createdAt: number;
}

export interface ChosenTender extends MyTender {
  buyerEmail: string;
}

interface SellerData {
  /** A full copy of every chosen tender, because the service stops serving them. */
  chosen: ChosenTender[];
}

export interface FoundRequests {
  requests: OpenRequest[];
  nextCursor: string | null;
}

export interface SellerState extends AccountState {
  /** All lists have the newest tender first. */
  chosen: ChosenTender[];
  waiting: MyTender[];
  /** Chosen tenders that the service no longer has. */
  past: ChosenTender[];
}

export class SellerService extends Account<SellerData> {
  protected readonly role = p.ROLE_SELLER;
  protected readonly appName = "seller";
  /** The tenders in the last answer of the service. */
  #served: MyTender[] = [];

  protected emptyData = (): SellerData => ({ chosen: [] });

  protected mergeData(restored: SellerData, current: SellerData): SellerData {
    const known = new Set(restored.chosen.map((t) => t.id));
    return { chosen: [...restored.chosen, ...current.chosen.filter((t) => !known.has(t.id))] };
  }

  protected resetView(): void {
    this.#served = [];
  }

  state(): SellerState {
    const saved = (this.user?.data.chosen ?? []).toSorted((a, b) => b.createdAt - a.createdAt);
    const served = new Set(this.#served.map((t) => t.id));
    // Until the first answer, only the time tells whether the service has it.
    const isPast = (t: ChosenTender) => (this.loaded ? !served.has(t.id) : this.now() >= t.request.expiresAt + RETENTION);
    const chosenIds = new Set(saved.map((t) => t.id));
    return {
      ...this.accountState(),
      chosen: saved.filter((t) => !isPast(t)),
      waiting: this.#served.filter((t) => !chosenIds.has(t.id)),
      past: saved.filter(isPast),
    };
  }

  protected async fetchAll(user: User<SellerData>): Promise<void> {
    const answer = await this.operator.myTenders(user.keys, user.certificate);
    if (this.user !== user) return;
    const served: MyTender[] = [];
    let saveNeeded = false;
    for (const entry of answer.tenders) {
      let tender: MyTender;
      try {
        tender = this.#openTender(user, entry.tender, entry.request);
      } catch {
        continue; // A record that fails its checks is discarded.
      }
      served.push(tender);
      if (!entry.award || user.data.chosen.some((t) => t.id === tender.id)) continue;
      try {
        const award = p.verifyAward(this.signingKey, entry.award);
        if (award.tender_id !== tender.id || award.request_id !== tender.request.id) continue;
        user.data.chosen.push({ ...tender, buyerEmail: p.openContact(user.keys, entry.award.sealed_contact!) });
        saveNeeded = true;
      } catch {
        continue;
      }
    }
    this.#served = served;
    if (saveNeeded) await this.save();
  }

  #openTender(user: User<SellerData>, tenderRecord: p.WireRecord, requestRecord: p.WireRecord): MyTender {
    const tender = p.verifyTender(this.signingKey, tenderRecord);
    const request = p.verifyRequest(this.signingKey, requestRecord);
    if (tender.request_id !== request.request_id) throw new Error("the request is not the one of the tender");
    const content = p.openTenderAsSeller(user.keys, tender, tenderRecord.sealed_for_seller!);
    return {
      id: tender.tender_id,
      request: describeRequest(request),
      price: content.price,
      currency: content.currency,
      message: content.message,
      createdAt: tender.created_at,
    };
  }

  async search(query: SearchQuery): Promise<FoundRequests> {
    const user = this.requireUser();
    const answer = await this.operator.search(query, user.keys, user.certificate);
    const requests: OpenRequest[] = [];
    for (const record of answer.requests) {
      try {
        requests.push(describeRequest(p.verifyRequest(this.signingKey, record)));
      } catch {
        // A record that fails its checks is discarded.
      }
    }
    return { requests, nextCursor: answer.next_cursor };
  }

  async submit(tender: NewTender): Promise<void> {
    const user = this.requireUser();
    const { requestId, price, currency, message } = tender;
    if (!p.isValidPrice(price) || !p.isValidCurrency(currency) || !p.isValidMessage(message)) throw new AppError("bad_params");
    const params = { request_id: requestId, price, currency, message };
    const call = p.sealSigned(this.kemKey, "submit_tender", params, user.keys, user.certificate);
    try {
      await this.operator.send("submit_tender", { request_id: requestId, seller_email: user.email }, call);
    } catch (error) {
      if (mayHaveSucceeded(error)) throw new AppError("submit_unsure", { cause: error });
      if (error instanceof AppError && error.code === "conflict") throw new AppError("already_tendered", { cause: error });
      throw error;
    } finally {
      // Whatever happened, the list now shows whether the service has the tender.
      await this.refresh();
    }
  }
}

const describeRequest = (r: p.RequestPublic): OpenRequest => ({
  id: r.request_id,
  title: r.title,
  description: r.description,
  tags: r.tags,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});
