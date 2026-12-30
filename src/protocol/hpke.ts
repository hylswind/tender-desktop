// HPKE base mode (RFC 9180) with ML-KEM-768, HKDF-SHA256 and AES-256-GCM,
// single-shot, byte compatible with Go's crypto/hpke.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

const ENC_SIZE = 1088;
const NONCE_SIZE = 12;
const TAG_SIZE = 16;

const utf8 = (s: string) => new TextEncoder().encode(s);
const EMPTY: Uint8Array = new Uint8Array(0);

export function concat(...parts: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts));
}

const u16 = (n: number) => Uint8Array.of(n >> 8, n & 0xff);

const hmac = (key: Uint8Array, data: Uint8Array) =>
  new Uint8Array(createHmac("sha256", key).update(data).digest());

function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  let out = EMPTY;
  let block = EMPTY;
  for (let i = 1; out.length < length; i++) {
    block = hmac(prk, concat(block, info, Uint8Array.of(i)));
    out = concat(out, block);
  }
  return out.slice(0, length);
}

// suite_id = "HPKE" || KEM 0x0041 || KDF 0x0001 || AEAD 0x0002
const SUITE_ID = concat(utf8("HPKE"), u16(0x0041), u16(0x0001), u16(0x0002));

const labeledExtract = (salt: Uint8Array, label: string, ikm: Uint8Array) =>
  hmac(salt, concat(utf8("HPKE-v1"), SUITE_ID, utf8(label), ikm));

const labeledExpand = (prk: Uint8Array, label: string, info: Uint8Array, length: number) =>
  hkdfExpand(prk, concat(u16(length), utf8("HPKE-v1"), SUITE_ID, utf8(label), info), length);

function keySchedule(sharedSecret: Uint8Array, info: Uint8Array) {
  const context = concat(
    Uint8Array.of(0),
    labeledExtract(EMPTY, "psk_id_hash", EMPTY),
    labeledExtract(EMPTY, "info_hash", info),
  );
  const secret = labeledExtract(sharedSecret, "secret", EMPTY);
  const exporter = labeledExpand(secret, "exp", context, 32);
  return {
    key: labeledExpand(secret, "key", context, 32),
    nonce: labeledExpand(secret, "base_nonce", context, NONCE_SIZE),
    exportSecret: (exporterContext: string, length: number) =>
      labeledExpand(exporter, "sec", utf8(exporterContext), length),
  };
}

export function gcmSeal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const c = createCipheriv("aes-256-gcm", key, nonce);
  return concat(c.update(plaintext), c.final(), c.getAuthTag());
}

export function gcmOpen(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array): Uint8Array {
  if (sealed.length < TAG_SIZE) throw new Error("ciphertext too short");
  const split = sealed.length - TAG_SIZE;
  const d = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_SIZE });
  d.setAuthTag(sealed.subarray(split));
  return concat(d.update(sealed.subarray(0, split)), d.final());
}

export type Exporter = (exporterContext: string, length: number) => Uint8Array;

/** Encrypts to an ML-KEM-768 public key. `sealed` is enc followed by the ciphertext. */
export function hpkeSeal(
  publicKey: Uint8Array,
  info: string,
  plaintext: Uint8Array,
): { sealed: Uint8Array; exportSecret: Exporter } {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey, new Uint8Array(randomBytes(32)));
  const ks = keySchedule(sharedSecret, utf8(info));
  return { sealed: concat(cipherText, gcmSeal(ks.key, ks.nonce, plaintext)), exportSecret: ks.exportSecret };
}

/** Decrypts with the 64 byte ML-KEM-768 seed. Throws when authentication fails. */
export function hpkeOpen(
  seed: Uint8Array,
  info: string,
  sealed: Uint8Array,
): { plaintext: Uint8Array; exportSecret: Exporter } {
  if (sealed.length < ENC_SIZE) throw new Error("ciphertext too short");
  const { secretKey } = ml_kem768.keygen(seed);
  const sharedSecret = ml_kem768.decapsulate(sealed.slice(0, ENC_SIZE), secretKey);
  const ks = keySchedule(sharedSecret, utf8(info));
  return { plaintext: gcmOpen(ks.key, ks.nonce, sealed.subarray(ENC_SIZE)), exportSecret: ks.exportSecret };
}
