// Client of the operator service, the only server besides Google that an app
// talks to. The API is specified in docs/API.md of the tender-operator repository.
import * as p from "../protocol/index.ts";
import { AppError } from "./errors.ts";

const TIMEOUT = 60_000;

/** Whether the service may have stored something although a sealed call failed with this error. */
export const mayHaveSucceeded = (error: unknown): boolean =>
  !(error instanceof AppError) || ["network", "bad_response", "internal"].includes(error.code);

export class OperatorClient {
  readonly #origin: string;

  constructor(url: string) {
    this.#origin = new URL(url).origin;
  }

  async #fetch<T>(url: URL, init: RequestInit): Promise<T> {
    let status: number;
    let body: any;
    try {
      const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
      status = response.status;
      body = await response.json();
    } catch (cause) {
      // The request may or may not have reached the service.
      throw new AppError("network", { cause });
    }
    if (status !== 200) throw new AppError(typeof body?.error === "string" ? body.error : "internal");
    return body as T;
  }

  /**
   * Sends a sealed call and returns the enclave service's result, or throws its
   * error code. Only a seller passes `login`: a buyer's certificate would tell
   * the operator who the buyer is.
   */
  async send<T>(op: string, outer: object, call: p.SealedCall<T>, login?: SellerLogin): Promise<T> {
    const url = new URL("/v1/sealed", this.#origin);
    const body = JSON.stringify({ op, ...outer, sealed: p.encodeBytes(call.sealed) });
    const { sealed_response } = await this.#fetch<{ sealed_response: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(login && loginHeaders(login, "POST", url, body)) },
      body,
    });
    let response: p.SealedResponse<T>;
    try {
      response = call.openResponse(p.decodeBytes(sealed_response));
    } catch (cause) {
      throw new AppError("bad_response", { cause });
    }
    if (!response.ok) throw new AppError(response.error);
    return response.result;
  }

  readTenders(requestId: string, readToken: string): Promise<{ request: p.WireRecord; tenders: p.WireRecord[]; awards: p.WireRecord[] }> {
    return this.#fetch(new URL(`/v1/requests/${requestId}/tenders`, this.#origin), {
      headers: { [p.HEADER_READ_TOKEN]: readToken },
    });
  }

  #sellerGet<T>(target: string, login: SellerLogin): Promise<T> {
    const url = new URL(target, this.#origin);
    return this.#fetch(url, { headers: loginHeaders(login, "GET", url, "") });
  }

  search(query: SearchQuery, login: SellerLogin): Promise<{ requests: p.WireRecord[]; next_cursor: string | null }> {
    const params = new URLSearchParams();
    if (query.text.trim()) params.set("q", query.text);
    for (const tag of query.tags) params.append("tags", tag);
    if (query.cursor) params.set("cursor", query.cursor);
    // A "?" with nothing after it would be sent, but is not part of url.search.
    return this.#sellerGet(`/v1/requests${params.size ? `?${params}` : ""}`, login);
  }

  myTenders(login: SellerLogin): Promise<{ tenders: { tender: p.WireRecord; request: p.WireRecord; award: p.WireRecord | null }[] }> {
    return this.#sellerGet("/v1/my/tenders", login);
  }
}

/** What a seller proves their identity with. */
export interface SellerLogin {
  keys: p.UserKeys;
  certificate: Uint8Array;
}

const loginHeaders = ({ keys, certificate }: SellerLogin, method: string, url: URL, body: string): Record<string, string> => ({
  [p.HEADER_CERTIFICATE]: p.encodeBytes(certificate),
  [p.HEADER_SIGNATURE]: p.signLogin(keys, method, url.pathname + url.search, body),
});

export interface SearchQuery {
  text: string;
  tags: string[];
  cursor?: string;
}
