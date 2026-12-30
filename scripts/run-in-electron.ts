// Runs scripts one after another inside Electron's own Node.js, whose
// cryptography comes from BoringSSL and not from the OpenSSL of a normal Node.js.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

// Outside Electron, the electron package exports the path of its executable.
const electron = createRequire(import.meta.url)("electron") as unknown as string;
for (const script of process.argv.slice(2)) {
  const { status, error } = spawnSync(electron, [script], {
    stdio: "inherit",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
