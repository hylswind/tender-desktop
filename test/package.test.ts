// Packages both apps with a configuration of its own and, on Windows, starts the
// packaged programs. It replaces the contents of dist.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getCurrentFuseWire, FuseState, FuseV1Options } from "@electron/fuses";
import { chromium } from "playwright-core";
import { APPS } from "../scripts/build.ts";
import type { AppId } from "../scripts/build.ts";
import type { Config } from "../src/app/config.ts";
import { removeFolder } from "./stack.ts";

const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "tender-package-"));
const unpacked = join(dir, "unpacked");
const ids = Object.keys(APPS) as AppId[];
const programFolder = (id: AppId) => join(root, "dist", APPS[id]);

before(() => {
  const key = (size: number) => Buffer.alloc(size, 1).toString("base64url");
  const config: Config = {
    operator_url: "http://127.0.0.1:9",
    google_client_id: "test",
    enclave_public_keys: { kem_public_key: key(1184), signing_public_key: key(1952) },
  };
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify(config));
  execFileSync(process.execPath, [join(root, "scripts/package.ts"), file], { stdio: "inherit" });

  if (process.platform !== "win32") return;
  const zip = join(root, "dist", "requestack-windows-x64.zip");
  // Windows PowerShell cannot use the modules of a PowerShell 7 that started this test.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
  const command = `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath '${zip}' -DestinationPath '${unpacked}'`;
  execFileSync("powershell", ["-NoProfile", "-Command", command], { env, stdio: "inherit" });
});
after(() => removeFolder(dir));

for (const id of ids) {
  test(`the packaged ${id} app has no test sign-in and runs only its own code`, async () => {
    const code = readFileSync(join(programFolder(id), "resources", "app.asar"), "latin1");
    assert.ok(code.includes("https://accounts.google.com/o/oauth2/v2/auth"));
    // Only the enclave service exchanges the code and has the secret.
    assert.ok(!code.includes("oauth2.googleapis.com") && !code.includes("client_secret"));
    assert.ok(!code.includes("TEST_EMAIL") && !code.includes("TEST_ENCLAVE_URL"));

    const fuses = await getCurrentFuseWire(join(programFolder(id), `${APPS[id]}.exe`));
    assert.equal(fuses[FuseV1Options.RunAsNode], FuseState.DISABLE);
    assert.equal(fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable], FuseState.DISABLE);
    assert.equal(fuses[FuseV1Options.EnableNodeCliInspectArguments], FuseState.DISABLE);
    assert.equal(fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], FuseState.ENABLE);
    assert.equal(fuses[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE);
  });

  test(`the ${id} app from the zip file starts`, { skip: process.platform !== "win32" }, async () => {
    const port = id === "buyer" ? 19222 : 19223;
    const child = spawn(join(unpacked, APPS[id], `${APPS[id]}.exe`), [`--remote-debugging-port=${port}`], {
      stdio: "ignore",
      // Must have no effect.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--no-such-option" },
    });
    try {
      let browser;
      for (let attempt = 0; !browser; attempt++) {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
        if (!browser && (attempt === 60 || child.exitCode !== null)) assert.fail(`the program did not start (exit code ${child.exitCode})`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const page = browser.contexts()[0]!.pages()[0]!;
      await page.getByRole("button", { name: "Sign in with Google" }).waitFor({ timeout: 15_000 });
      assert.equal(await page.title(), APPS[id]);
      await browser.close();
    } finally {
      const exited = child.exitCode === null ? new Promise((resolve) => child.once("exit", resolve)) : null;
      child.kill();
      await exited;
    }
  });
}
