// Regenerates protocol/vectors/from-js.json from protocol/vectors/keys.json.
import { readFileSync, writeFileSync } from "node:fs";
import * as p from "../src/protocol/index.ts";

const dir = new URL("../protocol/vectors/", import.meta.url);
const keys = JSON.parse(readFileSync(new URL("keys.json", dir), "utf8"));
const enc = p.encodeBytes;
const dec = p.decodeBytes;
const utf8 = (s: string) => new TextEncoder().encode(s);

const user = (k: any) => p.userKeysFromSeeds(dec(k.kem_seed), dec(k.signing_seed));
const buyer = user(keys.buyer);
const seller = user(keys.seller);
const kem = dec(keys.enclave.kem_public_key);
const enclaveSeed = dec(keys.enclave.kem_seed);

const requestId = "00112233445566778899aabbccddeeff";
const tenderId = "ffeeddccbbaa99887766554433221100";

function call(op: string, outer: object, c: p.SealedCall<unknown>) {
  const { plaintext, exportSecret } = p.hpkeOpen(enclaveSeed, p.INFO_CALL, c.sealed);
  const inner = op === "register" ? p.unpad(plaintext.slice(1)) : plaintext.slice(1 + 3309);
  return {
    op,
    outer,
    sealed: enc(c.sealed),
    inner: new TextDecoder().decode(inner),
    response_key: enc(exportSecret("tender/v1/response", 32)),
  };
}

const info = "tender/v1/test";
const plaintext = utf8("sealed by JavaScript");
const hpke = p.hpkeSeal(kem, info, plaintext);
const out = {
  note: "Produced by the JavaScript implementation.",
  hpke_to_enclave: {
    info,
    plaintext: enc(plaintext),
    sealed: enc(hpke.sealed),
    export_context: "tender/v1/test export",
    exported: enc(hpke.exportSecret("tender/v1/test export", 48)),
  },
  calls: [
    call("register", {}, p.sealRegister(kem, p.ROLE_BUYER, {
      code: "4/authorization-code", codeVerifier: "v".repeat(43), redirectUri: "http://127.0.0.1:50000",
    }, buyer)),
    call("create_request", {}, p.sealSigned(kem, "create_request", {
      request_id: requestId, title: "Website redesign 網站改版 <&>", description: "Line 1\nLine 2 📄",
      tags: ["Software development", "Graphic and UI design"], expires_at: 1801209600,
    }, buyer, dec(keys.buyer.certificate))),
    call("submit_tender", { request_id: requestId, seller_email: keys.seller.email }, p.sealSigned(kem, "submit_tender", {
      request_id: requestId, price: "480000", currency: "TWD", message: "六週完成。 Six weeks <&>.",
    }, seller, dec(keys.seller.certificate))),
    call("award", { request_id: requestId, tender_ids: [tenderId] }, p.sealSigned(kem, "award", {
      request_id: requestId, tender_ids: [tenderId],
    }, buyer, dec(keys.buyer.certificate))),
  ],
};
writeFileSync(new URL("from-js.json", dir), JSON.stringify(out, null, 2) + "\n");
