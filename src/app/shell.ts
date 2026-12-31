// The Electron part that both apps share: one window, the saved file and the
// calls from the renderer.
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell } from "electron";
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Account, AccountState, Deps, Storage } from "./account.ts";
import type { Config } from "./config.ts";
import { AppError } from "./errors.ts";
import type { Result } from "./errors.ts";
import { googleSignIn } from "./google.ts";
import type { CommonCalls } from "../shared.ts";

type Service = Account<any> & { state(): AccountState };

/** Embedded by scripts/build.ts. */
declare const __CONFIG__: Config;

export interface AppOptions<S extends Service> {
  name: string;
  backupName: string;
  create(deps: Deps): S;
  /** The calls that only this app has. */
  calls(service: S): Record<string, (...args: any[]) => Promise<unknown>>;
  // Only the test programs, which are never packaged, set the rest.
  /** Replaces the Google login. */
  signIn?: Deps["signIn"];
  /** Replaces the folder in the user data folder. */
  directory?: string;
}

/** One file, encrypted for the Windows user, that is replaced as a whole. */
function fileStorage(name: string, directory: string): Storage {
  const path = join(directory, "data.bin");
  return {
    async load() {
      let encrypted: Buffer;
      try {
        encrypted = await readFile(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      return (await safeStorage.decryptStringAsync(encrypted)).result;
    },
    async save(text) {
      const encrypted = await safeStorage.encryptStringAsync(text);
      await mkdir(directory, { recursive: true });
      const file = await open(`${path}.new`, "w");
      try {
        await file.writeFile(encrypted);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(`${path}.new`, path);
    },
    async setAside() {
      const kept = join(directory, `data-${Date.now()}.old`);
      await rename(path, kept);
      dialog.showErrorBox(
        name,
        `This version of the app can't use the data saved on this computer. The data was moved to ${kept}. ` +
          "Sign in again or restore a backup file.",
      );
    },
    async clear() {
      const others = (await readdir(directory)).filter((file) => file === "data.bin.new" || /^data-\d+\.old$/.test(file));
      // The file in use goes last, so that it is still there when another one can't be deleted.
      for (const file of [...others, "data.bin"]) await rm(join(directory, file), { force: true, maxRetries: 5 });
    },
  };
}

export function runApp<S extends Service>(options: AppOptions<S>): void {
  // Would turn off the check of Google's TLS certificate.
  delete process.env["NODE_TLS_REJECT_UNAUTHORIZED"];
  const directory = options.directory ?? join(app.getPath("appData"), options.name);
  app.setPath("userData", directory);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  let window: BrowserWindow | undefined;
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());

  const signInWithGoogle: Deps["signIn"] = (nonce, signal) =>
    googleSignIn({
      clientId: __CONFIG__.google_client_id,
      clientSecret: __CONFIG__.google_client_secret,
      nonce,
      signal,
      openBrowser: (url) => shell.openExternal(url),
    });

  void app.whenReady().then(async () => {
    const service = options.create({
      config: __CONFIG__,
      storage: fileStorage(options.name, directory),
      signIn: options.signIn ?? signInWithGoogle,
    });
    try {
      await service.load();
    } catch (error) {
      dialog.showErrorBox(options.name, `The app can't read its data in ${directory}.`);
      throw error;
    }
    service.onChange = () => window?.webContents.send("state", service.state());

    let backup: string | null = null;
    const common: { [K in keyof CommonCalls]: (...args: any[]) => ReturnType<CommonCalls[K]> } = {
      async signIn() {
        await service.signIn();
        window?.show();
        window?.focus();
      },
      cancelSignIn: async () => service.cancelSignIn(),
      signOut: () => service.signOut(),
      refresh: () => service.refresh(),
      async exportBackup(passphrase: string) {
        const file = await service.exportBackup(passphrase);
        const { filePath } = await dialog.showSaveDialog(window!, { defaultPath: options.backupName });
        if (!filePath) return null;
        try {
          await writeFile(filePath, file);
        } catch (cause) {
          throw new AppError("write_failed", { cause });
        }
        return basename(filePath);
      },
      async chooseBackup() {
        const { filePaths } = await dialog.showOpenDialog(window!, { properties: ["openFile"] });
        if (!filePaths[0]) return null;
        try {
          backup = await readFile(filePaths[0], "utf8");
        } catch (cause) {
          throw new AppError("read_failed", { cause });
        }
        return basename(filePaths[0]);
      },
      async restoreBackup(passphrase: string, replace: boolean) {
        if (backup === null) throw new AppError("bad_backup");
        const result = await service.restoreBackup(backup, passphrase, replace);
        if (result.status === "restored") backup = null;
        return result;
      },
    };
    for (const [name, call] of Object.entries({ ...common, ...options.calls(service) })) {
      ipcMain.handle(name, async (_event, ...args): Promise<Result<unknown>> => {
        try {
          return { ok: true, value: await call(...args) };
        } catch (error) {
          if (error instanceof AppError) return { ok: false, code: error.code };
          console.error(name, "failed", error);
          return { ok: false, code: "internal" };
        }
      });
    }
    ipcMain.handle("getState", () => service.state());

    Menu.setApplicationMenu(null);
    // The spell checker would download dictionaries, even for a window without it.
    session.defaultSession.setSpellCheckerLanguages([]);
    session.defaultSession.setSpellCheckerEnabled(false);
    window = new BrowserWindow({
      title: options.name,
      width: 1280,
      height: 900,
      minWidth: 640,
      minHeight: 560,
      backgroundColor: "#ffffff",
      show: false,
      webPreferences: {
        preload: join(app.getAppPath(), "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    window.on("closed", () => {
      window = undefined;
      service.stop();
    });
    window.once("ready-to-show", () => window?.show());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, permission, answer) =>
      answer(permission === "clipboard-sanitized-write"),
    );
    await window.loadFile(join(app.getAppPath(), "index.html"));
  });
}
