// Runs the whole exchange against the real enclave service with fresh random
// keys, so both directions are covered beyond the fixed vectors. The test plays
// the operator service, which keeps the records. Needs the Go toolchain.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildProgram, startEnclave } from "../../test/stack.ts";
import * as p from "./index.ts";

type StoredRecord = p.WireRecord & { type: string };

const ROUNDS = 10;
const dir = mkdtempSync(join(tmpdir(), "live-"));
let program: string;

before(() => {
  program = buildProgram("tender-enclave", "./internal/testenclave", dir);
});
after(() => rmSync(dir, { recursive: true, force: true }));

for (let round = 1; round <= ROUNDS; round++) {
  test(`live exchange with Go, round ${round}`, async () => {
    const enclave = await startEnclave(program);
    const exited = new Promise((resolve) => enclave.process.once("exit", resolve));
    async function send<T>(op: string, call: p.SealedCall<T>, outer: object = {}, records: StoredRecord[] = []) {
      const http = await fetch(`${enclave.url}/invoke`, {
        method: "POST",
        body: JSON.stringify({ op, outer, sealed: p.encodeBytes(call.sealed), records }),
      });
      assert.equal(http.status, 200);
      const answer = (await http.json()) as { sealed_response: string; writes: StoredRecord[] };
      const response = call.openResponse(p.decodeBytes(answer.sealed_response));
      assert.ok(response.ok, JSON.stringify(response));
      return { result: response.result, writes: answer.writes };
    }

    try {
      const kem = p.decodeBytes(enclave.kem_public_key);
      const signing = p.decodeBytes(enclave.signing_public_key);
      const buyer = p.generateUserKeys();
      const seller = p.generateUserKeys();
      const register = async (role: p.Role, keys: p.UserKeys, email: string) => {
        const token = await enclave.token(email, p.googleNonce(keys));
        const { result } = await send("register", p.sealRegister(kem, role, token, keys));
        const cert = p.decodeBytes(result.certificate);
        assert.equal(p.acceptCertificate(signing, cert, role, keys).email, email);
        return cert;
      };
      const buyerCert = await register(p.ROLE_BUYER, buyer, "buyer@example.com");
      const sellerCert = await register(p.ROLE_SELLER, seller, "seller@example.com");

      const request_id = p.newId();
      const created = await send("create_request", p.sealSigned(kem, "create_request", {
        request_id, title: "網站改版", description: "Line 1\nLine 2", tags: ["Legal"], expires_at: Math.floor(Date.now() / 1000) + 86400,
      }, buyer, buyerCert));
      assert.equal(p.verifyRequest(signing, created.result.request).request_id, request_id);
      const [request] = created.writes;

      const price = { price: "480000", currency: "TWD", message: "六週" };
      const submitted = await send(
        "submit_tender",
        p.sealSigned(kem, "submit_tender", { request_id, ...price }, seller, sellerCert),
        { request_id, seller_email: "seller@example.com" },
        [request!],
      );
      const own = p.verifyTender(signing, submitted.result.tender);
      const expected = { tender_id: own.tender_id, request_id, seller_email: "seller@example.com", ...price };
      assert.deepEqual(p.openTenderAsSeller(seller, own, submitted.result.tender.sealed_for_seller!), expected);
      const [tender] = submitted.writes;
      assert.deepEqual(p.openTenderAsBuyer(buyer, p.verifyTender(signing, tender!), tender!.sealed_for_buyer!), expected);

      const choice = { request_id, tender_ids: [own.tender_id] };
      const awarded = await send("award", p.sealSigned(kem, "award", choice, buyer, buyerCert), choice, [request!, tender!]);
      const [award] = awarded.writes;
      assert.deepEqual(awarded.result.awards, [award!.public_bytes]);
      assert.equal(p.verifyAward(signing, award!).tender_id, own.tender_id);
      assert.equal(p.openContact(seller, award!.sealed_contact!), "buyer@example.com");
    } finally {
      enclave.process.stdin!.end();
      await exited;
    }
  });
}
