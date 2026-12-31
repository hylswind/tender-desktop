// What both apps share: one user with keys and a certificate, the data saved
// with them, and a refresh every minute. It does not depend on Electron.
import * as p from "../protocol/index.ts";
import { openBackup, sealBackup } from "./backup.ts";
import type { Config } from "./config.ts";
import { AppError } from "./errors.ts";
import { OperatorClient } from "./operator.ts";

const REFRESH_INTERVAL = 60_000;

/** Where the app keeps its data. The whole text is confidential. */
export interface Storage {
  load(): Promise<string | null>;
  save(text: string): Promise<void>;
  /** Keeps data that this build cannot use out of the way of new data. */
  setAside(): Promise<void>;
  /** Deletes the data, and what was set aside. When it fails, the data is still there. */
  clear(): Promise<void>;
}

export interface Deps {
  config: Config;
  storage: Storage;
  /** Returns a Google login whose ID token will have this nonce. */
  signIn(nonce: string, signal: AbortSignal): Promise<p.GoogleLogin>;
  /** Unix seconds. */
  now?: () => number;
}

export interface User<Data> {
  email: string;
  keys: p.UserKeys;
  certificate: Uint8Array;
  data: Data;
}

export interface AccountState {
  email: string | null;
  /** Error code of the last refresh, or null when it succeeded. */
  problem: string | null;
  /** False until a refresh has succeeded. */
  loaded: boolean;
}

export type RestoreResult = { status: "restored" } | { status: "other_keys"; email: string };

export abstract class Account<Data> {
  protected readonly deps: Deps;
  protected readonly operator: OperatorClient;
  protected readonly kemKey: Uint8Array;
  protected readonly signingKey: Uint8Array;
  protected user: User<Data> | null = null;
  protected problem: string | null = null;
  protected loaded = false;
  onChange: () => void = () => {};

  #saving: Promise<void> = Promise.resolve();
  #refreshing: Promise<void> | null = null;
  #refreshAgain = false;
  #timer: NodeJS.Timeout | undefined;
  #signIn: AbortController | null = null;

  protected abstract readonly role: p.Role;
  protected abstract readonly appName: string;
  protected abstract emptyData(): Data;
  /** Adds what `current` has and `restored` lacks. Both belong to the same keys. */
  protected abstract mergeData(restored: Data, current: Data): Data;
  protected abstract resetView(): void;
  protected abstract fetchAll(user: User<Data>): Promise<void>;

  constructor(deps: Deps) {
    this.deps = deps;
    this.operator = new OperatorClient(deps.config.operator_url);
    this.kemKey = p.decodeBytes(deps.config.enclave_public_keys.kem_public_key);
    this.signingKey = p.decodeBytes(deps.config.enclave_public_keys.signing_public_key);
  }

  protected now(): number {
    return this.deps.now?.() ?? Math.floor(Date.now() / 1000);
  }

  protected accountState(): AccountState {
    return { email: this.user?.email ?? null, problem: this.problem, loaded: this.loaded };
  }

  protected requireUser(): User<Data> {
    if (!this.user) throw new AppError("signed_out");
    return this.user;
  }

  // --- Saved data ---

  #serialize(user: User<Data>): string {
    return JSON.stringify({
      kem_seed: p.encodeBytes(user.keys.kemSeed),
      signing_seed: p.encodeBytes(user.keys.signingSeed),
      certificate: p.encodeBytes(user.certificate),
      data: user.data,
    });
  }

  #parse(text: string): User<Data> {
    const s = JSON.parse(text);
    const keys = p.userKeysFromSeeds(p.decodeBytes(s.kem_seed), p.decodeBytes(s.signing_seed));
    const certificate = p.decodeBytes(s.certificate);
    const { email } = p.acceptCertificate(this.signingKey, certificate, this.role, keys);
    return { email, keys, certificate, data: s.data };
  }

  /** Writes the user's data. Writes run one at a time, each with the data of that moment. */
  protected save(): Promise<void> {
    const write = async () => {
      if (this.user) await this.deps.storage.save(this.#serialize(this.user));
    };
    const result = this.#saving.then(write);
    this.#saving = result.catch(() => {});
    return result.catch((cause) => {
      throw new AppError("storage", { cause });
    });
  }

  async load(): Promise<void> {
    const text = await this.deps.storage.load().catch(() => undefined);
    if (text === null) return;
    let user: User<Data>;
    try {
      user = this.#parse(text!);
    } catch {
      // Unreadable, or its certificate is from an enclave service with other keys.
      await this.deps.storage.setAside();
      return;
    }
    this.#start(user);
  }

  // --- Sign-in ---

  async signIn(): Promise<void> {
    if (this.user) return;
    this.#signIn?.abort();
    const attempt = (this.#signIn = new AbortController());
    const keys = p.generateUserKeys();
    const login = await this.deps.signIn(p.googleNonce(keys), attempt.signal);
    const call = p.sealRegister(this.kemKey, this.role, login, keys);
    const result = await this.operator.send("register", {}, call);
    const certificate = p.decodeBytes(result.certificate);
    const { email } = p.acceptCertificate(this.signingKey, certificate, this.role, keys);
    if (attempt.signal.aborted) throw new AppError("sign_in_cancelled");
    await this.#use({ email, keys, certificate, data: this.emptyData() });
  }

  cancelSignIn(): void {
    this.#signIn?.abort();
  }

  /**
   * Deletes the user's keys and data from this computer. Signing in again makes
   * new keys, which are a new user to the platform even with the same email.
   */
  async signOut(): Promise<void> {
    const user = this.requireUser();
    // From here on nothing writes the data again, whatever is still running.
    this.user = null;
    const result = this.#saving.then(() => this.deps.storage.clear());
    this.#saving = result.catch(() => {});
    try {
      await result;
    } catch (cause) {
      this.user = user;
      throw new AppError("sign_out_failed", { cause });
    }
    clearInterval(this.#timer);
    this.problem = null;
    this.loaded = false;
    this.resetView();
    this.onChange();
  }

  /** Switches to a user only after the data is on disk. */
  async #use(user: User<Data>): Promise<void> {
    const previous = this.user;
    this.user = user;
    try {
      await this.save();
    } catch (error) {
      this.user = previous;
      throw error;
    }
    this.#start(user);
  }

  #start(user: User<Data>): void {
    this.user = user;
    this.problem = null;
    this.loaded = false;
    this.resetView();
    this.onChange();
    clearInterval(this.#timer);
    this.#timer = setInterval(() => void this.refresh(), REFRESH_INTERVAL);
    void this.refresh();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#signIn?.abort();
  }

  // --- Refresh ---

  /** Fetches everything again. A call during a running refresh starts another one after it. */
  refresh(): Promise<void> {
    if (this.#refreshing) {
      this.#refreshAgain = true;
      return this.#refreshing;
    }
    const run = async () => {
      do {
        this.#refreshAgain = false;
        const user = this.user;
        if (!user) return;
        let problem: string | null = null;
        try {
          await this.fetchAll(user);
        } catch (error) {
          problem = error instanceof AppError ? error.code : "internal";
        }
        if (this.user !== user) {
          this.#refreshAgain = true;
          continue;
        }
        this.problem = problem;
        if (!problem) this.loaded = true;
        this.onChange();
      } while (this.#refreshAgain);
    };
    return (this.#refreshing = run().finally(() => (this.#refreshing = null)));
  }

  // --- Export and import ---

  exportBackup(passphrase: string): Promise<string> {
    if (!passphrase) throw new AppError("no_passphrase");
    return sealBackup(this.appName, this.#serialize(this.requireUser()), passphrase);
  }

  /**
   * Restores an export file. Data on this computer that belongs to the same keys
   * is kept as well. Data of other keys is replaced only with `replace`.
   */
  async restoreBackup(file: string, passphrase: string, replace: boolean): Promise<RestoreResult> {
    const text = await openBackup(this.appName, file, passphrase);
    let restored: User<Data>;
    try {
      restored = this.#parse(text);
    } catch (cause) {
      throw new AppError("other_platform", { cause });
    }
    const current = this.user;
    if (current) {
      if (Buffer.compare(current.keys.signingSeed, restored.keys.signingSeed) === 0) {
        restored.data = this.mergeData(restored.data, current.data);
      } else if (!replace) {
        return { status: "other_keys", email: restored.email };
      }
    }
    await this.#use(restored);
    return { status: "restored" };
  }
}
