// Starts the real enclave service with its test issuer, and the real operator
// service with an empty PostgreSQL database. Needs Go, git and psql, and in
// TEST_DATABASE_URL a database on a server where it can create another one. The
// sources come from GitHub at fixed commits, or from the local checkouts named
// by TENDER_ENCLAVE_DIR and TENDER_OPERATOR_DIR.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Config } from "../src/app/config.ts";

const SOURCES = {
  "tender-enclave": { commit: "cf9190a429c826c854c748e433fbec373b6281c8", directory: process.env["TENDER_ENCLAVE_DIR"] },
  "tender-operator": { commit: "a1cb39cfcdcbefb4e52a99ce969a426c816f78b2", directory: process.env["TENDER_OPERATOR_DIR"] },
};

/** Builds a Go program of another repository and returns its path. */
export function buildProgram(repository: keyof typeof SOURCES, packagePath: string, dir: string): string {
  let source = SOURCES[repository].directory;
  if (!source) {
    source = join(dir, repository);
    const git = (...args: string[]) => execFileSync("git", args, { stdio: "inherit" });
    git("init", "--quiet", source);
    git("-C", source, "fetch", "--quiet", "--depth=1", `https://github.com/hylswind/${repository}`, SOURCES[repository].commit);
    git("-C", source, "checkout", "--quiet", "FETCH_HEAD");
  }
  const program = join(dir, `${repository}.exe`); // Windows needs the extension.
  execFileSync("go", ["build", "-o", program, packagePath], { cwd: source, stdio: "inherit" });
  return program;
}

/**
 * Windows refuses to delete read-only files, such as Git objects, and programs
 * that have only just ended. Unlike `rmSync`, `rm` handles both.
 */
export const removeFolder = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 10 });

export interface Enclave {
  url: string;
  kem_public_key: string;
  signing_public_key: string;
  process: ChildProcess;
  /** An ID token as Google would issue it. */
  token(email: string, nonce: string): Promise<string>;
}

export async function startEnclave(program: string, ...args: string[]): Promise<Enclave> {
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  const hello = JSON.parse(first.value ?? "null");
  return {
    ...hello,
    process: child,
    async token(email, nonce) {
      const response = await fetch(`${hello.url}/token`, { method: "POST", body: JSON.stringify({ email, nonce }) });
      return ((await response.json()) as { id_token: string }).id_token;
    },
  };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const stopped = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once("exit", resolve));

export interface Stack {
  config: Config;
  enclave: Enclave;
  /** Runs SQL in the operator's database. */
  sql(statement: string): string;
  stop(): Promise<void>;
}

/** `retention` is a Go duration such as "5s". */
export async function startStack(retention = "168h"): Promise<Stack> {
  const admin = process.env["TEST_DATABASE_URL"];
  if (!admin) throw new Error("TEST_DATABASE_URL is not set");
  const dir = mkdtempSync(join(tmpdir(), "tender-stack-"));
  const database = `tender_test_${randomBytes(6).toString("hex")}`;
  const url = new URL(admin);
  url.pathname = `/${database}`;
  const psql = (target: string, statement: string) =>
    execFileSync("psql", ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-d", target, "-c", statement], { encoding: "utf8" });

  const enclaveProgram = buildProgram("tender-enclave", "./internal/testenclave", dir);
  const operatorProgram = buildProgram("tender-operator", "./cmd/operator", dir);
  psql(admin, `CREATE DATABASE ${database} ENCODING 'UTF8' TEMPLATE template0`);

  const enclave = await startEnclave(enclaveProgram, "-retention", retention);
  const keys = { kem_public_key: enclave.kem_public_key, signing_public_key: enclave.signing_public_key };
  const keysFile = join(dir, "public-keys.json");
  writeFileSync(keysFile, JSON.stringify(keys));
  const address = `127.0.0.1:${await freePort()}`;
  const operator = spawn(operatorProgram, {
    stdio: ["ignore", "ignore", process.env["SHOW_OPERATOR_LOG"] ? "inherit" : "ignore"],
    env: {
      ...process.env,
      LISTEN_ADDR: address,
      DATABASE_URL: url.href,
      ENCLAVE_URL: enclave.url,
      ENCLAVE_KEYS_FILE: keysFile,
      RETENTION: retention,
    },
  });
  for (let attempt = 0; ; attempt++) {
    if (await fetch(`http://${address}/v1/requests`).then(() => true, () => false)) break;
    if (attempt === 100 || operator.exitCode !== null) throw new Error("the operator service did not start");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return {
    config: { operator_url: `http://${address}`, google_client_id: "test", enclave_public_keys: keys },
    enclave,
    sql: (statement) => psql(url.href, statement),
    async stop() {
      operator.kill();
      enclave.process.stdin!.end();
      await Promise.all([stopped(operator), stopped(enclave.process)]);
      psql(admin, `DROP DATABASE ${database}`);
      await removeFolder(dir);
    },
  };
}
