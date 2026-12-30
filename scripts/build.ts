// Bundles one app into a directory that Electron can run.
import { build } from "esbuild";
import type { BuildOptions } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkConfig } from "../src/app/config.ts";
import type { Config } from "../src/app/config.ts";

export const APPS = {
  buyer: "Sealed Tender Buyer",
  seller: "Sealed Tender Seller",
} as const;
export type AppId = keyof typeof APPS;

const root = join(import.meta.dirname, "..");

/** Only the tests pass another `main` than the app's own. */
export async function buildApp(id: AppId, config: Config, out: string, main = `src/${id}/main.ts`): Promise<void> {
  const common = {
    absWorkingDir: root,
    bundle: true,
    legalComments: "eof",
    logLevel: "warning",
  } satisfies BuildOptions;
  const node = { ...common, platform: "node", target: "node24", format: "cjs", external: ["electron"] } satisfies BuildOptions;
  await Promise.all([
    build({ ...node, entryPoints: [main], outfile: join(out, "main.cjs"), define: { __CONFIG__: JSON.stringify(checkConfig(config)) } }),
    build({ ...node, entryPoints: [`src/${id}/preload.ts`], outfile: join(out, "preload.cjs") }),
    build({
      ...common,
      entryPoints: { ui: `src/${id}/ui.tsx` },
      outdir: out,
      platform: "browser",
      target: "chrome140",
      jsx: "automatic",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    }),
    build({
      ...common,
      stdin: { contents: `@import "./ui/common.css";\n@import "./${id}/ui.css";`, resolveDir: join(root, "src"), loader: "css" },
      outfile: join(out, "ui.css"),
      loader: { ".woff2": "file", ".woff": "empty" },
      assetNames: "fonts/[name]-[hash]",
    }),
  ]);
  mkdirSync(join(out, "fonts"), { recursive: true });
  copyFileSync(join(root, "node_modules/@fontsource/archivo/LICENSE"), join(out, "fonts/LICENSE"));
  writeFileSync(join(out, "index.html"), readFileSync(join(root, "src/ui/index.html"), "utf8").replace("%NAME%", APPS[id]));
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  writeFileSync(join(out, "package.json"), JSON.stringify({ name: `sealed-tender-${id}`, productName: APPS[id], version, main: "main.cjs" }));
}
