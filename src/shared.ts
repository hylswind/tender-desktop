// Types and constants that the main process, the preload script and the
// renderer share. It has no imports from Node.js or Electron.
import type { AccountState, RestoreResult } from "./app/account.ts";
import type { Result } from "./app/errors.ts";
import type { SearchQuery } from "./app/operator.ts";
import type { BuyerState, Draft } from "./buyer/service.ts";
import type { FoundRequests, NewTender, SellerState } from "./seller/service.ts";

export const DAY = 86400;
/** How long after its expiry a request still accepts a choice, in seconds. */
export const RETENTION = 7 * DAY;
export const MAX_DAYS = 30;

type Remote<T> = { [K in keyof T]: T[K] extends (...args: infer A) => Promise<infer R> ? (...args: A) => Promise<Result<R>> : never };

export interface CommonCalls {
  signIn(): Promise<void>;
  cancelSignIn(): Promise<void>;
  /** Deletes the keys and data on this computer. */
  signOut(): Promise<void>;
  /** Does now what the app does every minute. The new state tells whether it succeeded. */
  refresh(): Promise<void>;
  /** Returns the name of the saved file, or null when the user cancelled. */
  exportBackup(passphrase: string): Promise<string | null>;
  /** Returns the name of the chosen file, or null when the user cancelled. */
  chooseBackup(): Promise<string | null>;
  /** Restores the chosen file. */
  restoreBackup(passphrase: string, replace: boolean): Promise<RestoreResult>;
}

export interface BuyerCalls extends CommonCalls {
  /** Returns the request ID. */
  publish(draft: Draft): Promise<string>;
  award(requestId: string, tenderIds: string[]): Promise<void>;
}

export interface SellerCalls extends CommonCalls {
  search(query: SearchQuery): Promise<FoundRequests>;
  submit(tender: NewTender): Promise<void>;
}

/** What the preload script exposes to the renderer as `window.tender`. */
export type Bridge<Calls, State extends AccountState> = Remote<Calls> & {
  getState(): Promise<State>;
  onState(listener: (state: State) => void): void;
};
export type BuyerBridge = Bridge<BuyerCalls, BuyerState>;
export type SellerBridge = Bridge<SellerCalls, SellerState>;

export const COMMON_CALLS = ["signIn", "cancelSignIn", "signOut", "refresh", "exportBackup", "chooseBackup", "restoreBackup"] as const;
export const BUYER_CALLS = [...COMMON_CALLS, "publish", "award"] as const satisfies (keyof BuyerCalls)[];
export const SELLER_CALLS = [...COMMON_CALLS, "search", "submit"] as const satisfies (keyof SellerCalls)[];
