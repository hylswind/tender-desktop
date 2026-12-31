import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as p from "./index.ts";

const load = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const keys = load("../../protocol/vectors/keys.json");
const go = load("../../protocol/vectors/from-go.json");
const js = load("../../protocol/vectors/from-js.json");
const validation = load("../../protocol/vectors/validation.json");
const dec = p.decodeBytes;
const enc = p.encodeBytes;

const user = (k: any) => p.userKeysFromSeeds(dec(k.kem_seed), dec(k.signing_seed));
const buyer = user(keys.buyer);
const seller = user(keys.seller);
const enclaveKey = dec(keys.enclave.signing_public_key);

const flip = (b: Uint8Array, i: number) => {
  const c = b.slice();
  c[i]! ^= 1;
  return c;
};

test("keys derive from their seeds", () => {
  for (const [u, k] of [[buyer, keys.buyer], [seller, keys.seller]] as const) {
    assert.equal(enc(u.kemPublicKey), k.kem_public_key);
    assert.equal(enc(u.signingPublicKey), k.signing_public_key);
    assert.equal(p.googleNonce(u), k.google_nonce);
  }
});

test("certificates issued by Go verify", () => {
  const b = p.acceptCertificate(enclaveKey, dec(keys.buyer.certificate), p.ROLE_BUYER, buyer);
  assert.equal(b.email, keys.buyer.email);
  assert.equal(b.issuedAt, 1800000000);
  const cert = dec(keys.seller.certificate);
  const s = p.acceptCertificate(enclaveKey, cert, p.ROLE_SELLER, seller);
  assert.equal(s.email, keys.seller.email);
  assert.throws(() => p.acceptCertificate(enclaveKey, cert, p.ROLE_BUYER, seller));
  assert.throws(() => p.acceptCertificate(enclaveKey, cert, p.ROLE_SELLER, buyer));
  for (const i of [0, 1, 9, 10, 300, 2000, 3399, 3400, 6708]) {
    assert.throws(() => p.verifyCertificate(enclaveKey, flip(cert, i)), `byte ${i}`);
  }
});

test("HPKE sealed by Go opens", () => {
  const v = go.hpke_to_buyer;
  assert.equal(enc(p.hpkeOpen(buyer.kemSeed, v.info, dec(v.sealed)).plaintext), v.plaintext);
  assert.throws(() => p.hpkeOpen(buyer.kemSeed, "tender/v1/other", dec(v.sealed)));
  assert.throws(() => p.hpkeOpen(seller.kemSeed, v.info, dec(v.sealed)));
  for (const i of [0, 1087, 1088, dec(v.sealed).length - 1]) {
    assert.throws(() => p.hpkeOpen(buyer.kemSeed, v.info, flip(dec(v.sealed), i)));
  }
});

test("HPKE sealed by JavaScript still opens and exports the same secret", () => {
  const v = js.hpke_to_enclave;
  const o = p.hpkeOpen(dec(keys.enclave.kem_seed), v.info, dec(v.sealed));
  assert.equal(enc(o.plaintext), v.plaintext);
  assert.equal(enc(o.exportSecret(v.export_context, 48)), v.exported);
});

test("responses sealed by Go open", () => {
  assert.equal(go.responses.length, 4);
  go.responses.forEach((v: any, i: number) => {
    const key = dec(js.calls[i].response_key);
    assert.deepEqual(p.openResponse(key, dec(v.sealed_response)), v.response);
    assert.throws(() => p.openResponse(key, flip(dec(v.sealed_response), 20)));
  });
});

test("records signed by Go verify and decrypt", () => {
  const request = p.verifyRequest(enclaveKey, go.request);
  assert.equal(request.title, "Website redesign 網站改版 <&>");
  assert.equal(request.description, "Line 1\nLine 2 📄");
  const tender = p.verifyTender(enclaveKey, go.tender);
  assert.equal(tender.request_id, request.request_id);
  assert.deepEqual(p.openTenderAsBuyer(buyer, tender, go.tender.sealed_for_buyer), go.tender_content);
  assert.deepEqual(p.openTenderAsSeller(seller, tender, go.tender.sealed_for_seller), go.tender_content);
  assert.throws(() => p.openTenderAsBuyer(seller, tender, go.tender.sealed_for_buyer));
  const award = p.verifyAward(enclaveKey, go.award);
  assert.equal(award.tender_id, tender.tender_id);
  assert.equal(p.openContact(seller, go.award.sealed_contact), go.buyer_email);
});

test("altered records are rejected", () => {
  assert.throws(() => p.verifyTender(enclaveKey, go.award));
  assert.throws(() => p.verifyTender(enclaveKey, { ...go.tender, public_bytes: enc(flip(dec(go.tender.public_bytes), 20)) }));
  assert.throws(() => p.verifyTender(enclaveKey, { ...go.tender, sealed_for_buyer: go.tender.sealed_for_seller }));
  assert.throws(() => p.verifyAward(enclaveKey, { ...go.award, sealed_contact: go.tender.sealed_for_seller }));
  assert.throws(() => p.verifyRequest(dec(keys.buyer.signing_public_key), go.request));
});

test("the padded register call has a fixed size and never truncates", () => {
  const kem = dec(keys.enclave.kem_public_key);
  const login = (code: string) => ({ code, codeVerifier: "v".repeat(43), redirectUri: "http://127.0.0.1:50000" });
  const size = (role: p.Role, code: string) => p.sealRegister(kem, role, login(code), buyer).sealed.length;
  assert.equal(size(p.ROLE_BUYER, "c"), 1088 + 1 + 8192 + 16);
  assert.equal(size(p.ROLE_SELLER, "c".repeat(512)), 1088 + 1 + 8192 + 16);
  assert.throws(() => size(p.ROLE_BUYER, "c".repeat(8192)));
});

test("input rules match the shared cases", () => {
  const accepts = (f: () => unknown) => {
    try {
      return f() !== false;
    } catch {
      return false;
    }
  };
  const rules: Record<string, (v: any) => unknown> = {
    base64url: (v) => dec(v),
    id: p.isValidId,
    email: p.isValidEmail,
    price: p.isValidPrice,
    currency: p.isValidCurrency,
    title: p.isValidTitle,
    message: p.isValidMessage,
    tags: p.isValidTags,
  };
  for (const [name, rule] of Object.entries(rules)) {
    const cases = validation[name];
    assert.ok(cases.valid.length > 0 && cases.invalid.length > 0);
    for (const v of cases.valid) assert.ok(accepts(() => rule(v)), `${name} rejects ${JSON.stringify(v)}`);
    for (const v of cases.invalid) assert.ok(!accepts(() => rule(v)), `${name} accepts ${JSON.stringify(v)}`);
  }
  const hex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
  for (const [frame, data] of validation.frame_hex.valid) assert.deepEqual(p.unpad(hex(frame)), hex(data));
  for (const frame of validation.frame_hex.invalid) assert.throws(() => p.unpad(hex(frame)));
  assert.deepEqual(p.TAG_GROUPS, load("../../protocol/tags.json"));
});
