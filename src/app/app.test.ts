// Tests of the parts that need no server of the platform.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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

/** Plays Google: checks the authorization request, and at the token endpoint the code and the PKCE verifier. */
async function fakeGoogle(answer: object) {
  let challenge = "";
  const forms: URLSearchParams[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body);
    forms.push(form);
    const valid = form.get("code") === "the code" && createHash("sha256").update(form.get("code_verifier")!).digest("base64url") === challenge;
    response.end(JSON.stringify(valid ? answer : { error: "invalid_grant" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    endpoints: { authorization: "https://google.test/auth", token: `http://127.0.0.1:${(server.address() as AddressInfo).port}/token` },
    forms,
    /** What the browser does once the user agrees. */
    async browse(address: string, reply: Record<string, string>) {
      const query = new URL(address).searchParams;
      challenge = query.get("code_challenge")!;
      const redirect = new URL(query.get("redirect_uri")!);
      assert.equal(redirect.hostname, "127.0.0.1");
      const wrong = await fetch(`${redirect.origin}/?code=forged&state=wrong`);
      assert.equal(wrong.status, 404);
      const page = await fetch(`${redirect.origin}/?${new URLSearchParams({ state: query.get("state")!, ...reply })}`);
      assert.equal(page.status, 200);
      return query;
    },
    stop: () => server.close(),
  };
}

test("Google sign-in uses PKCE, a state and the nonce", async () => {
  const google = await fakeGoogle({ id_token: "the token" });
  let query: URLSearchParams | undefined;
  const token = await googleSignIn(
    {
      clientId: "client",
      clientSecret: "secret",
      nonce: "the nonce",
      signal: new AbortController().signal,
      openBrowser: async (url) => {
        query = await google.browse(url, { code: "the code" });
      },
    },
    google.endpoints,
  );
  google.stop();
  assert.equal(token, "the token");
  assert.equal(query!.get("nonce"), "the nonce");
  assert.equal(query!.get("scope"), "openid email");
  assert.equal(query!.get("code_challenge_method"), "S256");
  assert.equal(google.forms[0]!.get("client_secret"), "secret");
  assert.equal(google.forms[0]!.get("redirect_uri"), query!.get("redirect_uri"));
});

test("Google sign-in reports a refusal, a cancellation and a bad answer", async () => {
  const google = await fakeGoogle({ error: "invalid_client" });
  const signIn = (openBrowser: (url: string) => Promise<unknown>, signal = new AbortController().signal) =>
    googleSignIn({ clientId: "client", nonce: "n", signal, openBrowser: async (url) => void (await openBrowser(url)) }, google.endpoints);
  await assert.rejects(signIn((url) => google.browse(url, { error: "access_denied" })), code("sign_in_cancelled"));
  await assert.rejects(signIn((url) => google.browse(url, { code: "the code" })), code("google_refused"));
  const abort = new AbortController();
  await assert.rejects(signIn(async () => abort.abort(), abort.signal), code("sign_in_cancelled"));
  google.stop();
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
    { skip_google: true },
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
