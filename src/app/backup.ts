// The export file: JSON with a scrypt salt, a nonce and the app's data under
// AES-256-GCM. The app name is authenticated, so a file only opens in its own app.
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { decodeBytes, encodeBytes } from "../protocol/index.ts";
import { AppError } from "./errors.ts";

// Not the name of the apps: another value would make existing backup files unreadable.
const FORMAT = "sealed-tender-backup";
const VERSION = 1;
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const TAG_SIZE = 16;

const deriveKey = (passphrase: string, salt: Uint8Array) =>
  new Promise<Buffer>((resolve, reject) =>
    // The same characters can be typed in different Unicode forms.
    scrypt(passphrase.normalize("NFKC"), salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key))),
  );

const aad = (app: string) => Buffer.from(`${FORMAT}/${VERSION}/${app}`);

export async function sealBackup(app: string, data: string, passphrase: string): Promise<string> {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await deriveKey(passphrase, salt), nonce).setAAD(aad(app));
  const ciphertext = Buffer.concat([cipher.update(data, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    app,
    salt: encodeBytes(salt),
    nonce: encodeBytes(nonce),
    ciphertext: encodeBytes(ciphertext),
  });
}

export async function openBackup(app: string, file: string, passphrase: string): Promise<string> {
  let salt: Uint8Array, nonce: Uint8Array, sealed: Uint8Array;
  try {
    const f = JSON.parse(file);
    if (f.format !== FORMAT || f.version !== VERSION || f.app !== app) throw new Error("not a backup of this app");
    salt = decodeBytes(f.salt);
    nonce = decodeBytes(f.nonce);
    sealed = decodeBytes(f.ciphertext);
    if (salt.length !== 16 || nonce.length !== 12 || sealed.length < TAG_SIZE) throw new Error("damaged backup");
  } catch (cause) {
    throw new AppError("bad_backup", { cause });
  }
  const key = await deriveKey(passphrase, salt);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_SIZE }).setAAD(aad(app));
    decipher.setAuthTag(sealed.subarray(-TAG_SIZE));
    return Buffer.concat([decipher.update(sealed.subarray(0, -TAG_SIZE)), decipher.final()]).toString("utf8");
  } catch (cause) {
    throw new AppError("wrong_passphrase", { cause });
  }
}
