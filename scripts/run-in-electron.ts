// Runs a script inside Electron's own Node.js, whose cryptography comes from
// BoringSSL and not from the OpenSSL of a normal Node.js.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

// Outside Electron, the electron package exports the path of its executable.
const electron = createRequire(import.meta.url)("electron") as unknown as string;
const { status, error } = spawnSync(electron, process.argv.slice(2), {
  stdio: "inherit",
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
});
if (error) throw error;
process.exit(status ?? 1);
