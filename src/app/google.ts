// Google login for a desktop app: the system browser, PKCE and a redirect to a
// local port. The authorization code goes to the enclave service only, which holds
// the client secret and gets the ID token from Google.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { GoogleLogin } from "../protocol/index.ts";
import { AppError } from "./errors.ts";

const AUTHORIZATION = "https://accounts.google.com/o/oauth2/v2/auth";

export interface GoogleOptions {
  clientId: string;
  /** Ties the ID token to the user's keys. */
  nonce: string;
  openBrowser(url: string): Promise<void>;
  signal: AbortSignal;
}

const PAGE = (text: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>Requestack</title>` +
  `<body style="font:18px/1.6 sans-serif;margin:15vh auto;max-width:30em;padding:0 24px"><p>${text}</p>`;

export async function googleSignIn(o: GoogleOptions): Promise<GoogleLogin> {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const code = new Promise<string>((resolve, reject) => {
      server.on("request", (request, response) => {
        const query = new URL(request.url ?? "/", redirect).searchParams;
        // Anything on this computer can call the port, so only the state counts.
        if (query.get("state") !== state) {
          response.writeHead(404).end();
          return;
        }
        const value = query.get("code");
        const text = value ? "You can close this tab and go back to the app." : "You are not signed in. Go back to the app to try again.";
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
        response.end(PAGE(text), () => (value ? resolve(value) : reject(new AppError("sign_in_cancelled"))));
      });
      const cancel = () => reject(new AppError("sign_in_cancelled"));
      if (o.signal.aborted) cancel();
      o.signal.addEventListener("abort", cancel);
    });
    code.catch(() => {}); // It can fail while the browser is still opening.

    const url = new URL(AUTHORIZATION);
    url.search = new URLSearchParams({
      client_id: o.clientId,
      redirect_uri: redirect,
      response_type: "code",
      scope: "openid email",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state,
      nonce: o.nonce,
      prompt: "select_account",
    }).toString();
    await o.openBrowser(url.href);

    return { code: await code, codeVerifier: verifier, redirectUri: redirect };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
