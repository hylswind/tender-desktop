// Operates both apps in their windows, against the real enclave and operator
// services. See test/stack.ts for what it needs. With SCREENSHOTS set to a
// directory, it saves a picture of each screen there.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { _electron } from "playwright-core";
import type { ElectronApplication, Page } from "playwright-core";
import { buildApp } from "../scripts/build.ts";
import type { AppId } from "../scripts/build.ts";
import { removeFolder, startStack } from "./stack.ts";
import type { Stack } from "./stack.ts";

const screenshots = process.env["SCREENSHOTS"];
const dir = mkdtempSync(join(tmpdir(), "tender-apps-"));
const running: ElectronApplication[] = [];
let stack: Stack;

interface App {
  electron: ElectronApplication;
  page: Page;
  data: string;
  shoot(name: string): Promise<void>;
  close(): Promise<void>;
}

async function launch(id: AppId, email: string, data = mkdtempSync(join(dir, "data-")), program: string = id, daysLater = 0): Promise<App> {
  const electron = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as unknown as string,
    args: [join(dir, program), ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
    env: { ...(process.env as Record<string, string>), TEST_EMAIL: email, TEST_ENCLAVE_URL: stack.enclave.url, TEST_DATA_DIRECTORY: data, TEST_DAYS_LATER: String(daysLater), XDG_CONFIG_HOME: data },
  });
  running.push(electron);
  const page = await electron.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("console", (message) => {
    if (message.type() === "error") console.error(id, message.text());
  });
  return {
    electron,
    page,
    data,
    async shoot(name) {
      if (screenshots) await page.screenshot({ path: join(screenshots, `${name}.png`), animations: "disabled" });
    },
    async close() {
      running.splice(running.indexOf(electron), 1);
      await electron.close();
    },
  };
}

/** Answers the next file dialogs, which a test cannot operate. */
const answerDialogs = (app: App, file: string) =>
  app.electron.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, file);

const button = (app: App, name: string | RegExp) => app.page.getByRole("button", { name, exact: typeof name === "string" });

async function publish(buyer: App, title: string, description: string, tags: string[], days: number) {
  await button(buyer, "New request").click();
  await buyer.page.getByLabel("Title").fill(title);
  await buyer.page.getByLabel("Description").fill(description);
  for (const tag of tags) await button(buyer, tag).click();
  await buyer.page.getByRole("slider").fill(String(days));
}

async function submit(seller: App, title: string, currency: string, price: string, message: string) {
  await button(seller, "Find requests").click();
  await button(seller, "Search").click();
  await button(seller, title).click();
  await seller.page.getByLabel("Currency").selectOption(currency);
  await seller.page.getByLabel("Price").fill(price);
  await seller.page.getByLabel("Message").fill(message);
  await button(seller, "Submit tender").click();
  await seller.page.getByRole("heading", { name: "Tender submitted" }).waitFor();
}

/** Reads the newest data without waiting for the next minute. */
async function refresh(app: App) {
  await button(app, "Refresh").click();
  await button(app, "Refreshed").waitFor();
  await button(app, "Refresh").waitFor();
}

/** Closes the app and starts it again with the same data. */
async function reload(app: App, id: AppId, email: string): Promise<App> {
  await app.close();
  return launch(id, email, app.data);
}

before(async () => {
  stack = await startStack();
  for (const id of ["buyer", "seller"] as const) await buildApp(id, stack.config, join(dir, id), `test/apps/${id}.ts`);
  await buildApp("buyer", stack.config, join(dir, "real-buyer"));
});
after(async () => {
  for (const electron of [...running]) await electron.close();
  await stack?.stop();
  await removeFolder(dir);
});

/** Runs a test and shows what every window held when it fails. */
function appTest(name: string, body: () => Promise<void>): void {
  test(name, async () => {
    try {
      await body();
    } catch (error) {
      for (const [i, electron] of running.entries()) {
        const page = electron.windows()[0];
        console.error(`Window ${i + 1} showed:\n${await page?.locator("body").innerText()}`);
        if (screenshots) await page?.screenshot({ path: join(screenshots, `failure-${i + 1}.png`) });
      }
      throw error;
    }
  });
}

const TITLE = "Website redesign and content migration";
const DESCRIPTION =
  "Our website has about 320 articles. We need a new layout and a move to a new content management system, live by the end of February, without losing search ranking.";

appTest("a buyer and sellers use both apps from sign-in to the buyer's email", async () => {
  let buyer = await launch("buyer", "lin@northpier.example");
  await buyer.page.getByRole("heading", { name: "Post a request without saying who you are" }).waitFor();
  await buyer.shoot("buyer-sign-in");
  await button(buyer, "Sign in with Google").click();

  // Nothing is sent before the buyer has confirmed the reminder.
  await buyer.page.getByRole("heading", { name: "New request" }).waitFor();
  await button(buyer, "Review and publish").click();
  await buyer.page.getByText("Enter a title.").waitFor();
  await buyer.shoot("buyer-new-errors");
  await publish(buyer, "Office move and disposal", "Move 40 desks to a new office and dispose of old furniture.", ["Logistics and transport"], 6);
  await button(buyer, "Review and publish").click();
  await buyer.page.getByRole("heading", { name: "Remove anything that could identify you" }).waitFor();
  assert.equal(stack.sql("SELECT count(*) FROM requests").trim(), "0");
  await button(buyer, "Publish request").click();
  await buyer.page.getByRole("heading", { name: "Office move and disposal" }).waitFor();
  await buyer.shoot("buyer-no-tenders");

  await publish(buyer, TITLE, DESCRIPTION, ["Software development", "Graphic and UI design"], 14);
  await buyer.shoot("buyer-new");
  await button(buyer, "Review and publish").click();
  await buyer.page.getByRole("dialog").waitFor();
  await buyer.shoot("buyer-check");
  await button(buyer, "Edit request").click();
  await button(buyer, "Review and publish").click();
  await button(buyer, "Publish request").click();
  await buyer.page.getByRole("heading", { name: TITLE }).waitFor();
  assert.equal(stack.sql("SELECT count(*) FROM requests").trim(), "2");

  const seller = await launch("seller", "studio@marrow.example");
  await seller.page.getByRole("heading", { name: "Only the buyer can read your price" }).waitFor();
  await seller.shoot("seller-sign-in");
  await button(seller, "Sign in with Google").click();
  // Nothing is searched before the seller asks for it.
  await seller.page.getByText("Enter words or pick tags, then search.").waitFor();
  await seller.shoot("seller-find-empty");
  await button(seller, "Search").click();
  await seller.page.getByText("2 requests, newest first").waitFor();
  await button(seller, "Choose tags").click();
  await button(seller, "Software development").click();
  await seller.page.waitForTimeout(1000);
  await seller.page.getByText("2 requests, newest first").waitFor();
  await button(seller, "Search").click();
  await seller.page.getByText("1 request, newest first").waitFor();
  await seller.shoot("seller-find-tags");
  await button(seller, "Hide tags").click();
  await seller.page.getByRole("searchbox").fill("articles ranking");
  await seller.page.getByRole("searchbox").press("Enter");
  await seller.page.getByText("1 request, newest first").waitFor();
  await seller.shoot("seller-find");
  await seller.page.getByRole("searchbox").fill("nothing like this");
  await button(seller, "Search").click();
  await seller.page.getByText("No matching requests.").waitFor();
  await seller.page.getByRole("searchbox").fill("");
  await button(seller, "Search").click();
  await button(seller, TITLE).click();
  await seller.page.getByLabel("Price").fill("four");
  await button(seller, "Submit tender").click();
  await seller.page.getByText("Enter a price with digits only").waitFor();
  await seller.page.getByLabel("Price").fill("480,000");
  await seller.page.getByLabel("Message").fill(
    "Six weeks. Covers a new site structure, 12 page templates, migration of 320 articles and redirects from old URLs. A working test site in week three, and free fixes for 30 days after launch.",
  );
  await seller.shoot("seller-tender");
  await button(seller, "Submit tender").click();
  await seller.page.getByRole("heading", { name: "Tender submitted" }).waitFor();
  await seller.shoot("seller-submitted");

  const other = await launch("seller", "bids@olivegrid.example");
  await button(other, "Sign in with Google").click();
  await submit(other, TITLE, "USD", "14,200", "Eight weeks in three deliveries, each paid after you accept it. Includes an accessibility report.");
  await submit(other, "Office move and disposal", "TWD", "60000", "Two days, including disposal.");

  await refresh(buyer);
  await buyer.page.getByRole("heading", { name: "2 tenders" }).waitFor();
  await buyer.page.getByText("TWD 480,000").waitFor();
  for (const box of await buyer.page.getByRole("checkbox").all()) await box.check();
  await buyer.shoot("buyer-tenders");
  // The order of tenders from the same second is random.
  await buyer.page.getByRole("article").filter({ hasText: "bids@olivegrid.example" }).getByRole("checkbox").uncheck();
  await button(buyer, "Choose 1 tender").click();
  await buyer.page.getByRole("heading", { name: "Share your email with 1 seller?" }).waitFor();
  await buyer.shoot("buyer-confirm");
  await button(buyer, "Go back").click();
  assert.equal(stack.sql("SELECT count(*) FROM awards").trim(), "0");
  await button(buyer, "Choose 1 tender").click();
  await button(buyer, "Choose and share email").click();
  await buyer.page.getByText("Your email was shared").waitFor();
  await buyer.shoot("buyer-chosen");

  // The list says what each request waits for.
  await button(buyer, "Open for tenders (2)").waitFor();
  assert.equal(await button(buyer, /^(Choosing|Past) \(/).count(), 0);
  await buyer.page.clock.setFixedTime(Date.now() + 8 * 86400_000);
  await button(buyer, "Backup and restore").click();
  await button(buyer, "Choosing (1)").waitFor();
  await button(buyer, /^Office move and disposal.*1 tender.*Choose by/).click();
  await buyer.page.getByRole("checkbox").waitFor();
  await buyer.shoot("buyer-choosing");
  await button(buyer, "Open for tenders (1)").click();
  assert.equal(await button(buyer, new RegExp(`^${TITLE}`)).isVisible(), false);

  await button(seller, "My tenders").click();
  await seller.page.getByRole("heading", { name: "Waiting for buyer (1)" }).waitFor();
  await refresh(seller);
  await seller.page.getByRole("heading", { name: "Chosen (1)" }).waitFor();
  await seller.page.getByText("lin@northpier.example").waitFor();
  await seller.shoot("seller-mine-chosen");
  await button(seller, TITLE).click();
  await seller.shoot("seller-details-chosen");
  await button(seller, "Copy email").click();
  await button(seller, "Copied").waitFor();
  assert.equal(await seller.electron.evaluate(({ clipboard }) => clipboard.readText()), "lin@northpier.example");

  // The other seller learns nothing about the choice.
  const waiting = await reload(other, "seller", "bids@olivegrid.example");
  await button(waiting, "My tenders").click();
  await waiting.page.getByRole("heading", { name: "Waiting for buyer (2)" }).waitFor();
  assert.equal(await waiting.page.getByText("lin@northpier.example").count(), 0);
  await waiting.shoot("seller-mine-waiting");
  await button(waiting, TITLE).click();
  await waiting.shoot("seller-details-waiting");

  // Nothing confidential is on disk in plaintext.
  for (const app of [buyer, seller]) {
    assert.ok(readdirSync(app.data).includes("data.bin"));
    const saved = readFileSync(join(app.data, "data.bin")).toString("latin1");
    assert.ok(!saved.includes("kem_seed") && !saved.includes("northpier"));
  }

  // Once the platform has deleted the requests, the buyer still has the chosen tender.
  await buyer.close();
  buyer = await launch("buyer", "lin@northpier.example", buyer.data, "buyer", 40);
  await button(buyer, "Past (2)").waitFor();
  await button(buyer, /^Office move and disposal.*None chosen, ended/).click();
  await buyer.page.getByRole("heading", { name: "None chosen" }).waitFor();
  await buyer.shoot("buyer-past-none");
  await button(buyer, new RegExp(`^${TITLE}.*1 chosen, ended`)).click();
  await buyer.page.getByRole("heading", { name: "1 chosen tender" }).waitFor();
  await buyer.page.getByText("Six weeks.").waitFor();
  assert.equal(await buyer.page.getByText("bids@olivegrid.example").count(), 0);
  await buyer.shoot("buyer-past");
  await button(buyer, "Copy studio@marrow.example").click();
  await buyer.page.getByText("Copied").waitFor();
  assert.equal(await buyer.electron.evaluate(({ clipboard }) => clipboard.readText()), "studio@marrow.example");

  // Backup and restore.
  const file = join(dir, "requestack-buyer-backup");
  await answerDialogs(buyer, file);
  await button(buyer, "Backup and restore").click();
  await buyer.shoot("buyer-backup");
  await buyer.page.getByLabel("Set a passphrase").fill("correct horse");
  await buyer.page.getByLabel("Enter it again").fill("correct");
  await button(buyer, "Export backup file").click();
  await buyer.page.getByText("The two passphrases are different.").waitFor();
  await buyer.page.getByLabel("Enter it again").fill("correct horse");
  await button(buyer, "Export backup file").click();
  await buyer.page.getByText("Saved as requestack-buyer-backup.").waitFor();
  await button(seller, "Backup and restore").click();
  await seller.shoot("seller-backup");

  const fresh = await launch("buyer", "");
  await answerDialogs(fresh, file);
  await button(fresh, "Restore from a backup file").click();
  await button(fresh, "Choose file").click();
  await fresh.page.getByLabel("Passphrase").fill("wrong");
  await button(fresh, "Restore").click();
  await fresh.page.getByText("Wrong passphrase.").waitFor();
  await fresh.shoot("buyer-restore-error");
  await fresh.page.getByLabel("Passphrase").fill("correct horse");
  await button(fresh, "Restore").click();
  await fresh.page.getByRole("heading", { name: "2 tenders, 1 chosen" }).waitFor();
  assert.equal(await fresh.page.getByText("lin@northpier.example").count(), 1);

  // Restoring over the data of another user asks first.
  const third = await launch("buyer", "third@example.com");
  await answerDialogs(third, file);
  await button(third, "Sign in with Google").click();
  await button(third, "Backup and restore").click();
  await button(third, "Choose file").click();
  await third.page.getByLabel("Passphrase", { exact: true }).fill("correct horse");
  await button(third, "Restore").click();
  await third.page.getByRole("heading", { name: "Replace the data on this computer?" }).waitFor();
  await third.shoot("buyer-replace");
  await button(third, "Replace data").click();
  await third.page.getByText("Your data was restored.").waitFor();
  await third.page.getByText("lin@northpier.example").waitFor();
});

appTest("signing out deletes the data and leaves nothing on the screens", async () => {
  const title = "Translate a product manual";
  const dataFiles = (app: App) => readdirSync(app.data).filter((file) => file.startsWith("data"));
  const signOut = async (app: App) => {
    await button(app, "Sign out").click();
    await button(app, "Sign out and delete").click();
    await button(app, "Sign in with Google").waitFor();
    assert.deepEqual(dataFiles(app), []);
  };

  const buyer = await launch("buyer", "mei@harbor.example");
  await button(buyer, "Sign in with Google").click();
  await publish(buyer, title, "About 120 pages from English to Japanese.", ["Other"], 10);
  await button(buyer, "Review and publish").click();
  await button(buyer, "Publish request").click();
  await buyer.page.getByRole("heading", { name: title }).waitFor();
  await button(buyer, "New request").click();
  await buyer.page.getByLabel("Title").fill("An unfinished draft");

  const seller = await launch("seller", "words@inkwell.example");
  await button(seller, "Sign in with Google").click();
  await submit(seller, title, "TWD", "90000", "Four weeks.");
  await button(seller, "Find requests").click();
  await seller.page.getByRole("searchbox").fill("manual");
  await button(seller, "Search").click();
  await seller.page.getByText("1 request, newest first").waitFor();

  await button(seller, "Sign out").click();
  await seller.page.getByRole("heading", { name: "Sign out and delete the data on this computer?" }).waitFor();
  await seller.shoot("seller-sign-out");
  await button(seller, "Back up first").click();
  await seller.page.getByRole("heading", { name: "Backup and restore" }).waitFor();
  assert.deepEqual(dataFiles(seller), ["data.bin"]);
  writeFileSync(join(seller.data, "data-1.old"), "set aside earlier");
  writeFileSync(join(seller.data, "data.bin.new"), "left by a crash");
  await signOut(seller);

  // The new seller starts empty and can answer the same request.
  await button(seller, "Sign in with Google").click();
  await seller.page.getByText("Enter words or pick tags, then search.").waitFor();
  assert.equal(await seller.page.getByRole("searchbox").inputValue(), "");
  await button(seller, "My tenders").click();
  await seller.page.getByText("You haven’t submitted a tender yet.").waitFor();
  await submit(seller, title, "TWD", "85000", "Three weeks.");

  await button(buyer, new RegExp(`^${title}`)).click();
  await refresh(buyer);
  await buyer.page.getByRole("heading", { name: "2 tenders" }).waitFor();
  assert.equal(await buyer.page.getByRole("article").filter({ hasText: "words@inkwell.example" }).count(), 2);
  for (const box of await buyer.page.getByRole("checkbox").all()) await box.check();
  await buyer.shoot("buyer-same-seller");
  await button(buyer, "Sign out").click();
  await buyer.page.getByText("you can’t get back your 1 request").waitFor();
  await buyer.shoot("buyer-sign-out");
  await button(buyer, "Go back").click();
  await signOut(buyer);
  await button(buyer, "Sign in with Google").click();
  await buyer.page.getByText("No requests yet").waitFor();
  assert.equal(await buyer.page.getByLabel("Title").inputValue(), "");
});

// Skipped on a personal Windows computer, where it would use the data of an installed app.
const skip = process.platform === "win32" && !process.env["CI"];
test("the real program signs in only with Google, whatever the environment says", { skip }, async () => {
  const app = await launch("buyer", "anyone@example.com", undefined, "real-buyer");
  await app.electron.evaluate(({ shell }) => {
    shell.openExternal = async (url) => void ((globalThis as any).opened = url);
  });
  await button(app, "Sign in with Google").click();
  await button(app, "Continue in your browser").waitFor();
  const opened = new URL(await app.electron.evaluate(() => (globalThis as any).opened));
  assert.equal(opened.origin + opened.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(opened.searchParams.get("client_id"), stack.config.google_client_id);
  await button(app, "Cancel").click();
  await button(app, "Sign in with Google").waitFor();
});
