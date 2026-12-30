// Runs the whole exchange against a Go process with fresh random keys, so both
// directions are covered beyond the fixed vectors. Needs the Go toolchain.
// The Go side comes from the public tender-enclave repository at a fixed
// commit, or from the local checkout named by TENDER_ENCLAVE_DIR.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import * as p from "./index.ts";

const ENCLAVE_REPOSITORY = "https://github.com/hylswind/tender-enclave";
const ENCLAVE_COMMIT = "c84e30a80f15a1a8df640867d524f7e1b1188f3d";
const ROUNDS = 10;
const dir = mkdtempSync(join(tmpdir(), "interop-"));
const exe = join(dir, process.platform === "win32" ? "interop.exe" : "interop");

before(() => {
  let source = process.env["TENDER_ENCLAVE_DIR"];
  if (!source) {
    // Not `go install <path>@<commit>`: that fails while the default branch
    // of the repository has no go.mod.
    source = join(dir, "tender-enclave");
    const git = (...args: string[]) => execFileSync("git", args, { stdio: "inherit" });
    git("init", "--quiet", source);
    git("-C", source, "fetch", "--quiet", "--depth=1", ENCLAVE_REPOSITORY, ENCLAVE_COMMIT);
    git("-C", source, "checkout", "--quiet", "FETCH_HEAD");
  }
  execFileSync("go", ["build", "-o", exe, "./internal/interop"], { cwd: source, stdio: "inherit" });
});
after(() => rmSync(dir, { recursive: true, force: true }));

for (let round = 1; round <= ROUNDS; round++) {
  test(`live exchange with Go, round ${round}`, async () => {
    const child = spawn(exe, { stdio: ["pipe", "pipe", "inherit"] });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async () => {
      const r = JSON.parse((await lines.next()).value ?? "");
      assert.equal(r.error, undefined);
      return r;
    };
    const ask = (command: object) => {
      child.stdin.write(JSON.stringify(command) + "\n");
      return next();
    };
    async function send<T>(call: p.SealedCall<T>): Promise<{ result: T; written: any }> {
      const r = await ask({ sealed: p.encodeBytes(call.sealed) });
      const response = call.openResponse(p.decodeBytes(r.sealed_response));
      assert.ok(response.ok);
      return { result: response.result, written: r.written };
    }

    try {
      const hello = await next();
      const kem = p.decodeBytes(hello.kem_public_key);
      const signing = p.decodeBytes(hello.signing_public_key);
      const buyer = p.generateUserKeys();
      const seller = p.generateUserKeys();
      const register = async (role: p.Role, keys: p.UserKeys) => {
        const { result } = await send(p.sealRegister(kem, role, "token", keys));
        const cert = p.decodeBytes(result.certificate);
        p.acceptCertificate(signing, cert, role, keys);
        return cert;
      };
      const buyerCert = await register(p.ROLE_BUYER, buyer);
      const sellerCert = await register(p.ROLE_SELLER, seller);

      const request_id = p.newId();
      const created = await send(p.sealSigned(kem, "create_request", {
        request_id, title: "網站改版", description: "Line 1\nLine 2", tags: ["Legal"], expires_at: 1801209600,
      }, buyer, buyerCert));
      assert.equal(p.verifyRequest(signing, created.result.request).request_id, request_id);

      const price = { price: "480000", currency: "TWD", message: "六週" };
      const submitted = await send(p.sealSigned(kem, "submit_tender", { request_id, ...price }, seller, sellerCert));
      const own = p.verifyTender(signing, submitted.result.tender);
      const expected = { tender_id: own.tender_id, request_id, seller_email: "seller@example.com", ...price };
      assert.deepEqual(p.openTenderAsSeller(seller, own, submitted.result.tender.sealed_for_seller!), expected);
      const received = p.verifyTender(signing, submitted.written);
      assert.deepEqual(p.openTenderAsBuyer(buyer, received, submitted.written.sealed_for_buyer), expected);

      const awarded = await send(p.sealSigned(kem, "award", { request_id, tender_ids: [own.tender_id] }, buyer, buyerCert));
      assert.deepEqual(awarded.result.awards, [awarded.written.public_bytes]);
      assert.equal(p.verifyAward(signing, awarded.written).tender_id, own.tender_id);
      assert.equal(p.openContact(seller, awarded.written.sealed_contact), "buyer@example.com");
    } finally {
      child.stdin.end();
      await exited;
    }
  });
}
