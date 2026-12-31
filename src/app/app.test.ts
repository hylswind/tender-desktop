// Tests of the parts that need no server of the platform.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { formatPrice, formatTime, parsePrice, timeLeft } from "../ui/format.ts";
import { openBackup, sealBackup } from "./backup.ts";
import { checkConfig } from "./config.ts";
import { googleSignIn } from "./google.ts";

const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

test("a backup opens only in its own app, with its passphrase and unchanged", async () => {
  const file = await sealBackup("buyer", "資料", "correct horse");
  assert.equal(await openBackup("buyer", file, "correct horse"), "資料");
  await assert.rejects(openBackup("buyer", file, "wrong"), code("wrong_passphrase"));
  await assert.rejects(openBackup("seller", file, "correct horse"), code("bad_backup"));
  await assert.rejects(openBackup("buyer", "not a backup", "correct horse"), code("bad_backup"));
  const f = JSON.parse(file);
  assert.equal(f.format, "sealed-tender-backup"); // Existing files have it.
  const flipped = (f.ciphertext[0] === "A" ? "B" : "A") + f.ciphertext.slice(1);
  await assert.rejects(openBackup("buyer", JSON.stringify({ ...f, ciphertext: flipped }), "correct horse"), code("wrong_passphrase"));
  await assert.rejects(openBackup("buyer", JSON.stringify({ ...f, app: "seller" }), "correct horse"), code("bad_backup"));

  const again = JSON.parse(await sealBackup("buyer", "資料", "correct horse"));
  assert.notEqual(again.salt, f.salt);
  assert.notEqual(again.nonce, f.nonce);
});

/** What the browser does once the user has answered. Returns the query of Google's page. */
async function browse(address: string, reply: Record<string, string>) {
  const query = new URL(address).searchParams;
  const redirect = new URL(query.get("redirect_uri")!);
  assert.equal(redirect.hostname, "127.0.0.1");
  const wrong = await fetch(`${redirect.origin}/?code=forged&state=wrong`);
  assert.equal(wrong.status, 404);
  const page = await fetch(`${redirect.origin}/?${new URLSearchParams({ state: query.get("state")!, ...reply })}`);
  assert.equal(page.status, 200);
  return query;
}

test("Google sign-in uses PKCE, a state and the nonce", async () => {
  let query: URLSearchParams | undefined;
  const login = await googleSignIn({
    clientId: "client",
    nonce: "the nonce",
    signal: new AbortController().signal,
    openBrowser: async (url) => {
      assert.ok(url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
      query = await browse(url, { code: "4/the code" });
    },
  });
  assert.equal(login.code, "4/the code");
  assert.equal(login.redirectUri, query!.get("redirect_uri"));
  assert.equal(createHash("sha256").update(login.codeVerifier).digest("base64url"), query!.get("code_challenge"));
  assert.equal(query!.get("code_challenge_method"), "S256");
  assert.equal(query!.get("client_id"), "client");
  assert.equal(query!.get("nonce"), "the nonce");
  assert.equal(query!.get("scope"), "openid email");
});

test("Google sign-in reports a refusal and a cancellation", async () => {
  const signIn = (openBrowser: (url: string) => Promise<unknown>, signal = new AbortController().signal) =>
    googleSignIn({ clientId: "client", nonce: "n", signal, openBrowser: async (url) => void (await openBrowser(url)) });
  await assert.rejects(signIn((url) => browse(url, { error: "access_denied" })), code("sign_in_cancelled"));
  const abort = new AbortController();
  await assert.rejects(signIn(async () => abort.abort(), abort.signal), code("sign_in_cancelled"));
});

test("the build configuration is checked", () => {
  const key = (size: number) => Buffer.alloc(size).toString("base64url");
  const config = {
    operator_url: "http://127.0.0.1:8080",
    google_client_id: "client",
    enclave_public_keys: { kem_public_key: key(1184), signing_public_key: key(1952) },
  };
  checkConfig(config);
  checkConfig({ ...config, operator_url: "https://tender.example" });
  for (const wrong of [
    { operator_url: "http://tender.example" },
    { operator_url: "https://tender.example/api" },
    { google_client_id: "" },
    { enclave_public_keys: { kem_public_key: key(1), signing_public_key: key(1952) } },
    { google_client_secret: "secret" },
  ]) {
    assert.throws(() => checkConfig({ ...config, ...wrong }));
  }
});

test("prices and times are shown as in the design", () => {
  assert.equal(formatPrice("480000"), "480,000");
  assert.equal(formatPrice("1234567.8901"), "1,234,567.8901");
  assert.equal(formatPrice("999"), "999");
  assert.equal(parsePrice(" 1,234,567.50 "), "1234567.50");
  assert.equal(parsePrice("1,5"), "1,5");
  assert.equal(parsePrice("480000"), "480000");

  const at = (...date: [number, number, number, number, number]) => new Date(...date).getTime() / 1000;
  const now = at(2026, 11, 30, 10, 0);
  assert.equal(formatTime(at(2027, 0, 13, 14, 0), now), "Jan 13, 14:00");
  assert.equal(formatTime(at(2025, 0, 3, 9, 5), now), "Jan 3, 2025, 09:05");
  assert.equal(timeLeft(at(2027, 0, 13, 14, 0), now), "14 days left");
  assert.equal(timeLeft(at(2026, 11, 31, 1, 0), now), "1 day left");
  assert.equal(timeLeft(at(2026, 11, 30, 23, 0), now), "Closes today");
  assert.equal(timeLeft(now, now), "Closed");
});
