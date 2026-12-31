import { createHash, randomBytes } from "node:crypto";
import type { GoogleLogin } from "../src/protocol/index.ts";

/** A Google login as this user, from the test issuer of internal/testenclave. */
export async function testSignIn(enclaveUrl: string, email: string, nonce: string): Promise<GoogleLogin> {
  const codeVerifier = randomBytes(32).toString("base64url");
  const redirectUri = "http://127.0.0.1:50000";
  const body = JSON.stringify({
    email,
    nonce,
    code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
    redirect_uri: redirectUri,
  });
  const response = await fetch(`${enclaveUrl}/login`, { method: "POST", body });
  const { code } = (await response.json()) as { code: string };
  return { code, codeVerifier, redirectUri };
}
