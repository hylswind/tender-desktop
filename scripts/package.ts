// Builds the zip file for Windows, which holds both apps:
//   node scripts/package.ts <configuration file>
import { packager } from "@electron/packager";
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { APPS, buildApp } from "./build.ts";
import type { AppId } from "./build.ts";

const configFile = process.argv[2];
if (!configFile) throw new Error("usage: node scripts/package.ts <configuration file>");
const config = JSON.parse(readFileSync(configFile, "utf8"));

const root = join(import.meta.dirname, "..");
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });

const run = promisify(execFile);

async function packageApp(id: AppId): Promise<void> {
  const name = APPS[id];
  const source = join(dist, "build", id);
  await buildApp(id, config, source);
  const icon = join(root, "assets", `${id}.ico`);
  const [packaged] = await packager({
    dir: source,
    out: join(dist, "packaged"),
    name,
    platform: "win32",
    arch: "x64",
    electronVersion: createRequire(import.meta.url)("electron/package.json").version,
    asar: true,
    win32metadata: { FileDescription: name, ProductName: name, CompanyName: "" },
    ...(existsSync(icon) && { icon }),
  });
  const folder = join(dist, name);
  renameSync(packaged!, folder);

  // The program runs nothing but its own code, whatever the environment or the
  // command line says.
  await flipFuses(join(folder, `${name}.exe`), {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
}

await Promise.all((Object.keys(APPS) as AppId[]).map(packageApp));

const names = Object.values(APPS);
const zip = "requestack-windows-x64.zip";
if (process.platform === "win32") {
  // The tar of Windows writes zip files. Another one can come first in PATH.
  const tar = join(process.env["SystemRoot"]!, "System32", "tar.exe");
  await run(tar, ["-a", "-c", "-f", zip, ...names], { cwd: dist });
} else {
  await run("zip", ["-q", "-r", zip, ...names], { cwd: dist });
}
console.log(join(dist, zip));
