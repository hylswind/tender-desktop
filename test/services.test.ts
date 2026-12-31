// The whole flow of both apps without their windows, against the real enclave
// and operator services. See test/stack.ts for what it needs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Deps, Storage } from "../src/app/account.ts";
import { sealBackup } from "../src/app/backup.ts";
import type { Config } from "../src/app/config.ts";
import { BuyerService } from "../src/buyer/service.ts";
import type { Draft } from "../src/buyer/service.ts";
import { SellerService } from "../src/seller/service.ts";
import * as p from "../src/protocol/index.ts";
import { DAY, RETENTION } from "../src/shared.ts";
import { startStack } from "./stack.ts";
import type { Stack } from "./stack.ts";

const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DRAFT: Draft = { title: "網站改版與搬移", description: "約 320 篇文章。\n二月底上線。", tags: ["Software development"], days: 14 };

class MemoryStorage implements Storage {
  text: string | null = null;
  aside: string[] = [];
  load = async () => this.text;
  save = async (text: string) => void (this.text = text);
  setAside = async () => {
    this.aside.push(this.text!);
    this.text = null;
  };
  clear = async () => {
    this.text = null;
    this.aside = [];
  };
}

const running: { stop(): void }[] = [];

function open<S extends BuyerService | SellerService>(
  Service: new (deps: ConstructorParameters<typeof BuyerService>[0]) => S,
  stack: Stack,
  email: string,
  options: { storage?: MemoryStorage; now?: () => number; config?: Config; signIn?: Deps["signIn"] } = {},
) {
  const storage = options.storage ?? new MemoryStorage();
  const service = new Service({
    config: options.config ?? stack.config,
    storage,
    signIn: options.signIn ?? ((nonce) => stack.enclave.signIn(email, nonce)),
    ...(options.now && { now: options.now }),
  });
  running.push(service);
  return { service, storage };
}

async function signedIn<S extends BuyerService | SellerService>(...args: Parameters<typeof open<S>>) {
  const app = open<S>(...args);
  await app.service.signIn();
  await app.service.refresh();
  return app;
}

/** Refreshes until one succeeds and the state is as expected. A failed one leaves lists empty that were never loaded. */
async function until(service: BuyerService | SellerService, met: () => boolean) {
  for (let i = 0; i < 100; i++) {
    await service.refresh();
    const { problem } = service.state();
    if (!problem && met()) return;
    if (problem) console.error("a refresh failed:", problem);
    await sleep(100);
  }
  assert.fail("the expected state was not reached");
}

// The apps keep only an error code, so show why a call got no answer.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (...args) => {
  try {
    return await originalFetch(...args);
  } catch (error) {
    console.error("no answer from", String(args[0]), error);
    throw error;
  }
};

let stack: Stack;
before(async () => {
  stack = await startStack();
});
after(async () => {
  for (const service of running) service.stop();
  await stack.stop();
});

test("a request, a tender, a choice and the buyer's email", async () => {
  const buyer = await signedIn(BuyerService, stack, "buyer@example.com");
  const seller = await signedIn(SellerService, stack, "seller@example.com");
  const id = await buyer.service.publish(DRAFT);
  await buyer.service.refresh();
  assert.deepEqual(buyer.service.state().requests.map((r) => r.title), [DRAFT.title]);

  // Special characters must reach the server as they were signed.
  for (const query of [
    { text: "", tags: [] },
    { text: "", tags: ["Legal", "Software development"] },
    { text: "搬移 320", tags: [] },
  ]) {
    const found = await seller.service.search(query);
    assert.deepEqual(found.requests.map((r) => r.id), [id]);
    assert.equal(found.requests[0]!.description, DRAFT.description);
  }
  assert.equal((await seller.service.search({ text: "100% +a&b=c/?#~*'()", tags: ["Data and AI"] })).requests.length, 0);

  const tender = { requestId: id, price: "480000", currency: "TWD", message: "六週完成。" };
  await seller.service.submit(tender);
  assert.equal(seller.service.state().waiting[0]!.message, tender.message);
  await assert.rejects(seller.service.submit(tender), code("already_tendered"));

  await buyer.service.refresh();
  const [received] = buyer.service.state().requests[0]!.tenders;
  assert.equal(received!.email, "seller@example.com");
  assert.equal(received!.price, "480000");
  assert.equal(received!.chosen, false);

  await buyer.service.award(id, [received!.id]);
  await buyer.service.refresh();
  assert.equal(buyer.service.state().requests[0]!.tenders[0]!.chosen, true);
  await assert.rejects(buyer.service.award(id, [received!.id]), code("tender_mismatch"));

  await seller.service.refresh();
  const state = seller.service.state();
  assert.equal(state.waiting.length, 0);
  assert.equal(state.chosen[0]!.buyerEmail, "buyer@example.com");
  assert.equal(state.chosen[0]!.request.title, DRAFT.title);
  assert.deepEqual(JSON.parse(seller.storage.text!).data.chosen, state.chosen);

  // A second tender after the first choice, chosen in a second call.
  const other = await signedIn(SellerService, stack, "other@example.com");
  await other.service.submit({ ...tender, price: "1.5", currency: "USD" });
  await buyer.service.refresh();
  const second = buyer.service.state().requests[0]!.tenders.find((t) => !t.chosen)!;
  await buyer.service.award(id, [second.id]);
  await other.service.refresh();
  assert.equal(other.service.state().chosen.length, 1);
});

test("the newest request is first, also when several were published within a second", async () => {
  const { service } = await signedIn(BuyerService, stack, "fast@example.com");
  const titles = ["First", "Second", "Third", "Fourth"];
  for (const title of titles) await service.publish({ ...DRAFT, title });
  assert.deepEqual(service.state().requests.map((r) => r.title), titles.toReversed());
});

test("saved data is used at the next start, and a backup restores it elsewhere", async () => {
  const buyer = await signedIn(BuyerService, stack, "backup@example.com");
  const first = await buyer.service.publish({ ...DRAFT, title: "First" });
  const file = await buyer.service.exportBackup("passphrase");
  const later = await buyer.service.publish({ ...DRAFT, title: "Later" });

  const restarted = open(BuyerService, stack, "", { storage: buyer.storage });
  await restarted.service.load();
  await restarted.service.refresh();
  assert.equal(restarted.service.state().email, "backup@example.com");
  assert.equal(restarted.service.state().requests.length, 2);

  const elsewhere = open(BuyerService, stack, "");
  await assert.rejects(elsewhere.service.restoreBackup(file, "wrong", false), code("wrong_passphrase"));
  assert.deepEqual(await elsewhere.service.restoreBackup(file, "passphrase", false), { status: "restored" });
  await elsewhere.service.refresh();
  assert.deepEqual(elsewhere.service.state().requests.map((r) => r.id), [first]);

  // On the same computer, the request published since then stays.
  await buyer.service.restoreBackup(file, "passphrase", false);
  await buyer.service.refresh();
  assert.deepEqual(new Set(buyer.service.state().requests.map((r) => r.id)), new Set([first, later]));

  // Other keys are replaced only after the user has agreed.
  const other = await signedIn(BuyerService, stack, "other@example.com");
  const before = other.storage.text;
  assert.deepEqual(await other.service.restoreBackup(file, "passphrase", false), { status: "other_keys", email: "backup@example.com" });
  assert.equal(other.storage.text, before);
  await other.service.restoreBackup(file, "passphrase", true);
  assert.equal(other.service.state().email, "backup@example.com");

  const seller = await signedIn(SellerService, stack, "backup@example.com");
  await assert.rejects(seller.service.restoreBackup(file, "passphrase", true), code("bad_backup"));
});

test("data and backups from before the app kept copies still work", async () => {
  const buyer = await signedIn(BuyerService, stack, "older@example.com");
  const seller = await signedIn(SellerService, stack, "older-seller@example.com");
  const id = await buyer.service.publish(DRAFT);
  await seller.service.submit({ requestId: id, price: "1", currency: "TWD", message: "m" });
  await buyer.service.refresh();
  await buyer.service.award(id, [buyer.service.state().requests[0]!.tenders[0]!.id]);
  await buyer.service.refresh();

  const saved = JSON.parse(buyer.storage.text!);
  const [{ copy, ...older }] = saved.data.requests;
  assert.equal(copy.tenders.length, 1);
  saved.data.requests = [older];
  const file = await sealBackup("buyer", JSON.stringify(saved), "p");

  // The first refresh adds the copy.
  const elsewhere = open(BuyerService, stack, "");
  await elsewhere.service.restoreBackup(file, "p", false);
  await elsewhere.service.refresh();
  assert.deepEqual(JSON.parse(elsewhere.storage.text!).data.requests, [{ ...older, copy }]);

  // Restoring it here does not remove the copy, even without the platform.
  const config = { ...stack.config, operator_url: "http://127.0.0.1:9" };
  const later = open(BuyerService, stack, "", { storage: buyer.storage, config, now: () => copy.expiresAt + RETENTION });
  await later.service.load();
  await later.service.restoreBackup(file, "p", false);
  assert.deepEqual(later.service.state().past, [copy]);
});

test("a copy that could not be saved is saved by a later refresh", async () => {
  const buyer = await signedIn(BuyerService, stack, "full-disk@example.com");
  const seller = await signedIn(SellerService, stack, "full-disk-seller@example.com");
  const id = await buyer.service.publish(DRAFT);
  await seller.service.submit({ requestId: id, price: "1", currency: "TWD", message: "m" });
  await buyer.service.refresh();
  const { save } = buyer.storage;
  buyer.storage.save = async () => {
    throw new Error("disk full");
  };
  await buyer.service.award(id, [buyer.service.state().requests[0]!.tenders[0]!.id]);
  await buyer.service.refresh();
  assert.equal(buyer.service.state().problem, "storage");
  buyer.storage.save = save;
  await buyer.service.refresh();
  assert.equal(buyer.service.state().problem, null);
  assert.equal(JSON.parse(buyer.storage.text!).data.requests[0].copy.tenders.length, 1);
});

test("data that this build cannot use is kept aside", async () => {
  const storage = new MemoryStorage();
  storage.text = "damaged";
  const { service } = open(BuyerService, stack, "", { storage });
  await service.load();
  assert.equal(service.state().email, null);
  assert.deepEqual(storage.aside, ["damaged"]);
});

test("signing out deletes the data, and the next sign-in is a new buyer", async () => {
  const { service, storage } = await signedIn(BuyerService, stack, "leaving@example.com");
  const id = await service.publish(DRAFT);
  const file = await service.exportBackup("p");
  const { signing_seed } = JSON.parse(storage.text!);

  // While the data can't be deleted, the user stays signed in and keeps it.
  const { clear } = storage;
  storage.clear = async () => {
    throw new Error("file in use");
  };
  await assert.rejects(service.signOut(), code("sign_out_failed"));
  assert.equal(service.state().email, "leaving@example.com");
  storage.clear = clear;

  // A refresh and a save that are still running do not bring the data back.
  const { save } = storage;
  storage.save = async (text) => {
    await sleep(50);
    await save(text);
  };
  const publishing = service.publish({ ...DRAFT, title: "Still being sent" }).catch(() => {});
  const refreshing = service.refresh();
  await service.signOut();
  await Promise.all([publishing, refreshing]);
  storage.save = save;
  assert.equal(storage.text, null);
  assert.deepEqual(service.state(), { email: null, problem: null, loaded: false, requests: [], past: [] });
  await assert.rejects(service.signOut(), code("signed_out"));

  await service.signIn();
  await service.refresh();
  assert.equal(service.state().email, "leaving@example.com");
  assert.deepEqual(service.state().requests, []);
  assert.notEqual(JSON.parse(storage.text!).signing_seed, signing_seed);

  assert.deepEqual(await service.restoreBackup(file, "p", false), { status: "other_keys", email: "leaving@example.com" });
  await service.restoreBackup(file, "p", true);
  await service.refresh();
  assert.deepEqual(service.state().requests.map((r) => r.id), [id]);
});

test("a seller who signs in again is a new seller, and the buyer can choose both tenders", async () => {
  const buyer = await signedIn(BuyerService, stack, "twice-buyer@example.com");
  const { service: seller } = await signedIn(SellerService, stack, "twice@example.com");
  const id = await buyer.service.publish(DRAFT);
  const tender = { requestId: id, currency: "TWD", message: "m" };
  await seller.submit({ ...tender, price: "100" });
  const file = await seller.exportBackup("p");

  await seller.signOut();
  await seller.signIn();
  await seller.refresh();
  assert.deepEqual(seller.state().waiting, []);
  await seller.submit({ ...tender, price: "90" });
  assert.deepEqual(seller.state().waiting.map((t) => t.price), ["90"]);
  await assert.rejects(seller.submit({ ...tender, price: "80" }), code("already_tendered"));

  await buyer.service.refresh();
  const received = () => buyer.service.state().requests[0]!.tenders;
  assert.deepEqual(new Set(received().map((t) => `${t.email} ${t.price}`)), new Set(["twice@example.com 100", "twice@example.com 90"]));

  // Choosing the older one shows only with the older keys.
  await buyer.service.award(id, [received().find((t) => t.price === "100")!.id]);
  await seller.refresh();
  assert.deepEqual(seller.state().chosen, []);
  const older = open(SellerService, stack, "");
  await older.service.restoreBackup(file, "p", false);
  await older.service.refresh();
  assert.deepEqual(older.service.state().chosen.map((t) => [t.price, t.buyerEmail]), [["100", "twice-buyer@example.com"]]);

  await buyer.service.award(id, [received().find((t) => t.price === "90")!.id]);
  await seller.refresh();
  assert.deepEqual(seller.state().chosen.map((t) => t.price), ["90"]);
});

test("a request whose answer was lost is not published twice", async () => {
  const buyer = await signedIn(BuyerService, stack, "lost@example.com");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    await realFetch(...args);
    throw new TypeError("connection lost");
  };
  try {
    await assert.rejects(buyer.service.publish(DRAFT), code("publish_unsure"));
  } finally {
    globalThis.fetch = realFetch;
  }
  const id = await buyer.service.publish(DRAFT);
  await buyer.service.refresh();
  assert.deepEqual(buyer.service.state().requests.map((r) => r.id), [id]);
  assert.equal(JSON.parse(buyer.storage.text!).data.requests.length, 1);
});

test("a seller call has a login, a buyer call never has one", async () => {
  const buyer = await signedIn(BuyerService, stack, "headers-buyer@example.com");
  const seller = await signedIn(SellerService, stack, "headers-seller@example.com");
  const realFetch = globalThis.fetch;
  const sent: { target: string; login: boolean; body: string }[] = [];
  globalThis.fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    const login = headers.has("Tender-Certificate");
    assert.equal(headers.has("Tender-Signature"), login);
    sent.push({ target: new URL(String(url)).pathname, login, body: String(init?.body ?? "") });
    return realFetch(url, init);
  };
  try {
    const id = await buyer.service.publish(DRAFT);
    await buyer.service.refresh();
    assert.ok(sent.length >= 2 && sent.every((c) => !c.login));
    sent.length = 0;
    await seller.service.search({ text: "", tags: [] });
    await seller.service.submit({ requestId: id, price: "1", currency: "TWD", message: "m" });
    assert.ok(sent.length >= 3 && sent.every((c) => c.login));
    const call = sent.find((c) => c.target === "/v1/sealed")!;
    assert.deepEqual(Object.keys(JSON.parse(call.body)).sort(), ["op", "request_id", "sealed"]);
    sent.length = 0;
    await buyer.service.refresh();
    const [tender] = buyer.service.state().requests.find((r) => r.id === id)!.tenders;
    await buyer.service.award(id, [tender!.id]);
    assert.ok(sent.some((c) => c.target === "/v1/sealed") && sent.every((c) => !c.login));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a Google login works only with the keys it was made for, and only once", async () => {
  const other = p.googleNonce(p.generateUserKeys());
  const used = await stack.enclave.signIn("login@example.com", other);
  for (const expected of ["bad_id_token", "bad_code"]) {
    const { service, storage } = open(BuyerService, stack, "", { signIn: async () => used });
    await assert.rejects(service.signIn(), code(expected));
    assert.equal(service.state().email, null);
    assert.equal(storage.text, null);
  }
});

test("a rejected request leaves nothing behind", async () => {
  const fast = await signedIn(BuyerService, stack, "fast@example.com", { now: () => Math.floor(Date.now() / 1000) + 3600 });
  await assert.rejects(fast.service.publish({ ...DRAFT, days: 30 }), code("expiry_out_of_range"));
  await assert.rejects(fast.service.publish({ ...DRAFT, tags: ["Unknown"] }), code("bad_params"));
  assert.deepEqual(JSON.parse(fast.storage.text!).data.requests, []);
});

test("altered records are discarded", async () => {
  const buyer = await signedIn(BuyerService, stack, "altered@example.com");
  const seller = await signedIn(SellerService, stack, "altered-seller@example.com");
  const id = await buyer.service.publish({ ...DRAFT, title: "Alterable" });
  await seller.service.submit({ requestId: id, price: "1", currency: "TWD", message: "m" });
  await buyer.service.refresh();
  assert.equal(buyer.service.state().requests[0]!.tenders.length, 1);

  stack.sql(`UPDATE tenders SET sealed_for_buyer = (SELECT sealed_for_buyer FROM tenders WHERE request_id <> '${id}' LIMIT 1) WHERE request_id = '${id}'`);
  await buyer.service.refresh();
  assert.equal(buyer.service.state().requests[0]!.tenders.length, 0);

  stack.sql(`UPDATE requests SET public_bytes = convert_to(replace(convert_from(public_bytes, 'UTF8'), 'Alterable', 'Altered'), 'UTF8') WHERE request_id = '${id}'`);
  assert.ok(!(await seller.service.search({ text: "Alterable", tags: [] })).requests.some((r) => r.id === id));
  await seller.service.refresh();
  assert.equal(seller.service.state().waiting.length, 0);
  await buyer.service.refresh();
  assert.equal(buyer.service.state().problem, "unverified");
});

test("without the platform, the last state stays and the problem is reported", async () => {
  const config = { ...stack.config, operator_url: "http://127.0.0.1:9" };
  const buyer = await signedIn(BuyerService, stack, "offline@example.com");
  await buyer.service.publish(DRAFT);
  const offline = open(BuyerService, stack, "", { storage: buyer.storage, config });
  await offline.service.load();
  await offline.service.refresh();
  assert.equal(offline.service.state().email, "offline@example.com");
  assert.equal(offline.service.state().problem, "network");
  assert.equal(offline.service.state().loaded, false);

  // The platform keeps a chosen tender until its retention end, so only then is it past.
  const seller = await signedIn(SellerService, stack, "offline-seller@example.com");
  const { id, expiresAt } = buyer.service.state().requests[0]!;
  await seller.service.submit({ requestId: id, price: "1", currency: "TWD", message: "m" });
  await buyer.service.refresh();
  await buyer.service.award(id, [buyer.service.state().requests[0]!.tenders[0]!.id]);
  await seller.service.refresh();
  for (const [time, chosen, past] of [[expiresAt + RETENTION - 1, 1, 0], [expiresAt + RETENTION, 0, 1]] as const) {
    const { service } = open(SellerService, stack, "", { storage: seller.storage, config, now: () => time });
    await service.load();
    await service.refresh();
    assert.equal(service.state().chosen.length, chosen);
    assert.equal(service.state().past.length, past);
  }
});

test("after the retention end both keep the chosen tender, and the buyer every request", async () => {
  const short = await startStack("6s");
  try {
    // A one day request made by a clock that is almost a day behind.
    const lifetime = 4;
    const buyer = await signedIn(BuyerService, short, "buyer@example.com", { now: () => Math.floor(Date.now() / 1000) - DAY + lifetime });
    const seller = await signedIn(SellerService, short, "seller@example.com");
    const loser = await signedIn(SellerService, short, "loser@example.com");
    const id = await buyer.service.publish({ ...DRAFT, days: 1 });
    await buyer.service.publish({ ...DRAFT, title: "Unanswered", days: 1 });
    for (const s of [seller, loser]) await s.service.submit({ requestId: id, price: "96000", currency: "TWD", message: "十個工作天" });
    const published = () => buyer.service.state().requests.find((r) => r.id === id)!;
    const { expiresAt } = published();
    await sleep(expiresAt * 1000 - Date.now() + 200);

    const late = await signedIn(SellerService, short, "late@example.com");
    await assert.rejects(late.service.submit({ requestId: id, price: "1", currency: "TWD", message: "m" }), code("request_expired"));
    await buyer.service.refresh();
    await buyer.service.award(id, [published().tenders.find((t) => t.email === "seller@example.com")!.id]);
    await until(seller.service, () => seller.service.state().chosen.length === 1);

    // The buyer app's own clock is behind, so give it the real time for this part.
    const real = open(BuyerService, short, "", { storage: buyer.storage });
    await real.service.load();
    await until(real.service, () => real.service.state().requests.length === 0);
    assert.equal(real.service.state().problem, null);
    const kept = real.service.state().past;
    assert.deepEqual(new Set(kept.map((r) => r.title)), new Set([DRAFT.title, "Unanswered"]));
    const chosenFrom = kept.find((r) => r.id === id)!;
    assert.equal(chosenFrom.description, DRAFT.description);
    // Not the tender of the other seller.
    assert.deepEqual(chosenFrom.tenders.map((t) => [t.email, t.price, t.message]), [["seller@example.com", "96000", "十個工作天"]]);
    assert.ok(!real.storage.text!.includes("loser@example.com"));

    // A backup has them too, and the platform is not asked for them again.
    const restored = open(BuyerService, short, "", { now: () => expiresAt + RETENTION });
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => assert.fail("a request was sent");
    try {
      await restored.service.restoreBackup(await real.service.exportBackup("p"), "p", false);
      await restored.service.refresh();
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(restored.service.state().problem, null);
    assert.deepEqual(restored.service.state().past, kept);

    await until(seller.service, () => seller.service.state().past.length === 1);
    const [past] = seller.service.state().past;
    assert.equal(past!.buyerEmail, "buyer@example.com");
    assert.equal(past!.request.description, DRAFT.description);
    assert.equal(past!.message, "十個工作天");
    await until(loser.service, () => loser.service.state().waiting.length === 0);

    const elsewhere = open(SellerService, short, "");
    await elsewhere.service.restoreBackup(await seller.service.exportBackup("p"), "p", false);
    await elsewhere.service.refresh();
    assert.deepEqual(elsewhere.service.state().past, [past]);
  } finally {
    for (const service of running) service.stop();
    await short.stop();
  }
});
