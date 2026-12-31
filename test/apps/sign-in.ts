// Signs in with the test issuer of internal/testenclave instead of Google. Only
// the programs next to this file use it, and scripts/package.ts never builds them.
import { safeStorage } from "electron";
import type { Deps } from "../../src/app/account.ts";
import type { AppOptions } from "../../src/app/shell.ts";
import { DAY } from "../../src/shared.ts";

const env = (name: string): string => process.env[name] ?? "";

export function withTestSignIn<S extends AppOptions<any>>(app: S): S {
  // Linux has no key store in a test environment.
  if (process.platform === "linux") safeStorage.setUsePlainTextEncryption(true);
  return {
    ...app,
    directory: env("TEST_DATA_DIRECTORY"),
    create: (deps: Deps) => app.create({ ...deps, now: () => Math.floor(Date.now() / 1000) + Number(env("TEST_DAYS_LATER")) * DAY }),
    signIn: async (nonce: string) => {
      const body = JSON.stringify({ email: env("TEST_EMAIL"), nonce });
      const response = await fetch(`${env("TEST_ENCLAVE_URL")}/token`, { method: "POST", body });
      return ((await response.json()) as { id_token: string }).id_token;
    },
  };
}
