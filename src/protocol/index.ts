// Desktop app side of the shared byte formats. protocol/PROTOCOL.md in the
// tender-enclave repository is the specification and protocol/vectors holds the test
// vectors. This module uses node:crypto, so it runs in the main process only.
import { createHash, randomBytes } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { concat, gcmOpen, hpkeOpen, hpkeSeal } from "./hpke.ts";
import { isValidEmail } from "./validate.ts";

export { hpkeOpen, hpkeSeal } from "./hpke.ts";
export * from "./validate.ts";

export const ROLE_BUYER = 0;
export const ROLE_SELLER = 1;
export type Role = typeof ROLE_BUYER | typeof ROLE_SELLER;

export const INFO_CALL = "tender/v1/call";
export const INFO_SEALED_FOR_BUYER = "tender/v1/sealed_for_buyer";
export const INFO_SEALED_FOR_SELLER = "tender/v1/sealed_for_seller";
export const INFO_SEALED_CONTACT = "tender/v1/sealed_contact";
const EXPORT_RESPONSE = "tender/v1/response";

const CTX_CERTIFICATE = "tender/v1/certificate";
const CTX_RECORD = "tender/v1/record";
const CTX_CALL = "tender/v1/call";
// Specified in docs/API.md of the tender-operator repository, like the headers.
const CTX_LOGIN = "tender/v1/login";

export const HEADER_CERTIFICATE = "Tender-Certificate";
export const HEADER_SIGNATURE = "Tender-Signature";
export const HEADER_READ_TOKEN = "Tender-Read-Token";

const EMAIL_SIZE = 254;
const KEM_PUBLIC_KEY_SIZE = 1184;
const SIGNING_PUBLIC_KEY_SIZE = 1952;
const SIGNATURE_SIZE = 3309;
const CERT_PAYLOAD_SIZE = 1 + 1 + 8 + EMAIL_SIZE + KEM_PUBLIC_KEY_SIZE + SIGNING_PUBLIC_KEY_SIZE;
export const CERTIFICATE_SIZE = CERT_PAYLOAD_SIZE + SIGNATURE_SIZE;
export const REGISTER_INNER_SIZE = 8192;
const NONCE_SIZE = 12;

const utf8 = (s: string) => new TextEncoder().encode(s);
const parseJson = (b: Uint8Array) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(b));
const equal = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

// --- Encodings ---

export const encodeBytes = (b: Uint8Array): string => Buffer.from(b).toString("base64url");

/** Decodes unpadded base64url and rejects every non-canonical form. */
export function decodeBytes(s: string): Uint8Array {
  const b = new Uint8Array(Buffer.from(s, "base64url"));
  if (encodeBytes(b) !== s) throw new Error("invalid base64url");
  return b;
}

export const sha256 = (b: Uint8Array): Uint8Array => new Uint8Array(createHash("sha256").update(b).digest());

/** 32 bit big-endian length, data, then zeros up to `size`. Never truncates. */
export function pad(data: Uint8Array, size: number): Uint8Array {
  if (data.length > size - 4) throw new Error(`${data.length} bytes do not fit in a frame of ${size}`);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(data, 4);
  return out;
}

export function unpad(frame: Uint8Array): Uint8Array {
  if (frame.length < 4) throw new Error("frame too short");
  const n = new DataView(frame.buffer, frame.byteOffset).getUint32(0);
  if (n > frame.length - 4) throw new Error("frame length out of range");
  if (frame.subarray(4 + n).some((c) => c !== 0)) throw new Error("non-zero padding");
  return frame.slice(4, 4 + n);
}

export function decodeEmail(field: Uint8Array): string {
  if (field.length !== EMAIL_SIZE) throw new Error("invalid email field size");
  let n = field.length;
  while (n > 0 && field[n - 1] === 0) n--;
  const email = Buffer.from(field.subarray(0, n)).toString("latin1");
  if (!isValidEmail(email)) throw new Error("invalid email");
  return email;
}

// --- Keys ---

/** Seeds are what the app stores. Public keys are derived from them. */
export interface UserKeys {
  kemSeed: Uint8Array; // 64 bytes
  signingSeed: Uint8Array; // 32 bytes
  kemPublicKey: Uint8Array;
  signingPublicKey: Uint8Array;
}

export function userKeysFromSeeds(kemSeed: Uint8Array, signingSeed: Uint8Array): UserKeys {
  return {
    kemSeed,
    signingSeed,
    kemPublicKey: ml_kem768.keygen(kemSeed).publicKey,
    signingPublicKey: ml_dsa65.keygen(signingSeed).publicKey,
  };
}

export const generateUserKeys = (): UserKeys =>
  userKeysFromSeeds(new Uint8Array(randomBytes(64)), new Uint8Array(randomBytes(32)));

function sign(seed: Uint8Array, context: string, msg: Uint8Array): Uint8Array {
  return ml_dsa65.sign(msg, ml_dsa65.keygen(seed).secretKey, { context: utf8(context) });
}

function verify(publicKey: Uint8Array, context: string, msg: Uint8Array, sig: Uint8Array): void {
  if (sig.length !== SIGNATURE_SIZE || !ml_dsa65.verify(sig, msg, publicKey, { context: utf8(context) })) {
    throw new Error("invalid signature");
  }
}

/** 32 lowercase hex characters, for request_id and call_id. */
export const newId = (): string => randomBytes(16).toString("hex");

/** The OpenID Connect nonce that ties the ID token to the user's keys. */
export const googleNonce = (keys: UserKeys): string =>
  encodeBytes(sha256(concat(keys.kemPublicKey, keys.signingPublicKey)));

// --- Access to the operator service ---

/** A new read token. `token` goes in the Tender-Read-Token header, `hash` in the outer header of create_request. */
export function newReadToken(): { token: string; hash: string } {
  const token = new Uint8Array(randomBytes(32));
  return { token: encodeBytes(token), hash: encodeBytes(sha256(token)) };
}

/**
 * Signature for the Tender-Signature header. `target` must be exactly what goes
 * on the HTTP request line: `url.pathname + url.search` of the URL being fetched.
 * `body` is the exact text sent, empty for a GET.
 */
export const signLogin = (keys: UserKeys, method: string, target: string, body: string): string =>
  encodeBytes(sign(keys.signingSeed, CTX_LOGIN, utf8(`${method} ${target} ${encodeBytes(sha256(utf8(body)))}`)));

// --- Certificate ---

export interface Certificate {
  role: Role;
  issuedAt: number; // Unix seconds
  email: string;
  kemPublicKey: Uint8Array;
  signingPublicKey: Uint8Array;
}

export function verifyCertificate(enclaveSigningKey: Uint8Array, cert: Uint8Array): Certificate {
  if (cert.length !== CERTIFICATE_SIZE) throw new Error("invalid certificate size");
  const b = cert.slice(0, CERT_PAYLOAD_SIZE);
  verify(enclaveSigningKey, CTX_CERTIFICATE, b, cert.slice(CERT_PAYLOAD_SIZE));
  const role = b[1]! - 0x30;
  if (b[0] !== 1 || (role !== ROLE_BUYER && role !== ROLE_SELLER)) {
    throw new Error("invalid certificate version or role");
  }
  const kemAt = 10 + EMAIL_SIZE;
  const signingAt = kemAt + KEM_PUBLIC_KEY_SIZE;
  return {
    role,
    issuedAt: Number(new DataView(b.buffer).getBigUint64(2)),
    email: decodeEmail(b.slice(10, kemAt)),
    kemPublicKey: b.slice(kemAt, signingAt),
    signingPublicKey: b.slice(signingAt),
  };
}

/** Checks a certificate just received from register against what the app asked for. */
export function acceptCertificate(enclaveSigningKey: Uint8Array, cert: Uint8Array, role: Role, keys: UserKeys): Certificate {
  const c = verifyCertificate(enclaveSigningKey, cert);
  if (c.role !== role || !equal(c.kemPublicKey, keys.kemPublicKey) || !equal(c.signingPublicKey, keys.signingPublicKey)) {
    throw new Error("certificate is not for these keys and role");
  }
  return c;
}

// --- Sealed calls ---

export type CallParams = {
  create_request: { request_id: string; title: string; description: string; tags: string[]; expires_at: number };
  submit_tender: { request_id: string; price: string; currency: string; message: string };
  award: { request_id: string; tender_ids: string[] };
};

export type CallResults = {
  register: { certificate: string };
  create_request: { request: WireRecord };
  submit_tender: { tender: WireRecord };
  award: { awards: string[] };
};

export type SealedResponse<T> = { ok: true; result: T } | { ok: false; error: string };

export interface SealedCall<T> {
  sealed: Uint8Array;
  openResponse(sealedResponse: Uint8Array): SealedResponse<T>;
}

export function openResponse<T>(responseKey: Uint8Array, sealed: Uint8Array): SealedResponse<T> {
  const frame = gcmOpen(responseKey, sealed.slice(0, NONCE_SIZE), sealed.slice(NONCE_SIZE));
  return parseJson(unpad(frame)) as SealedResponse<T>;
}

function sealCall<T>(enclaveKemKey: Uint8Array, plaintext: Uint8Array): SealedCall<T> {
  const { sealed, exportSecret } = hpkeSeal(enclaveKemKey, INFO_CALL, plaintext);
  const key = exportSecret(EXPORT_RESPONSE, 32);
  return { sealed, openResponse: (r) => openResponse<T>(key, r) };
}

/** The result of a Google login, which only the enclave service can exchange for an ID token. */
export interface GoogleLogin {
  code: string;
  /** The PKCE code verifier. */
  codeVerifier: string;
  redirectUri: string;
}

/** Throws when the call does not fit in 8192 bytes. */
export function sealRegister(
  enclaveKemKey: Uint8Array,
  role: Role,
  login: GoogleLogin,
  keys: UserKeys,
): SealedCall<CallResults["register"]> {
  const inner = JSON.stringify({
    op: "register",
    call_id: newId(),
    params: {
      role,
      code: login.code,
      code_verifier: login.codeVerifier,
      redirect_uri: login.redirectUri,
      kem_public_key: encodeBytes(keys.kemPublicKey),
      signing_public_key: encodeBytes(keys.signingPublicKey),
    },
  });
  return sealCall(enclaveKemKey, concat(Uint8Array.of(0), pad(utf8(inner), REGISTER_INNER_SIZE)));
}

export function sealSigned<Op extends keyof CallParams>(
  enclaveKemKey: Uint8Array,
  op: Op,
  params: CallParams[Op],
  keys: UserKeys,
  certificate: Uint8Array,
): SealedCall<CallResults[Op]> {
  const inner = utf8(JSON.stringify({ op, call_id: newId(), certificate: encodeBytes(certificate), params }));
  return sealCall(enclaveKemKey, concat(Uint8Array.of(1), sign(keys.signingSeed, CTX_CALL, inner), inner));
}

// --- Records ---

/** A record as it travels in JSON. Binary values are base64url. */
export interface WireRecord {
  public_bytes: string;
  enclave_sig: string;
  sealed_for_buyer?: string;
  sealed_for_seller?: string;
  sealed_contact?: string;
}

export interface RequestPublic {
  type: "request";
  request_id: string;
  title: string;
  description: string;
  tags: string[];
  created_at: number;
  expires_at: number;
  sealed_owner_hash: string;
}

export interface TenderPublic {
  type: "tender";
  tender_id: string;
  request_id: string;
  seller_email: string;
  seller_kem_public_key: string;
  created_at: number;
  sealed_for_buyer_hash: string;
  sealed_for_seller_hash: string;
}

export interface AwardPublic {
  type: "award";
  tender_id: string;
  request_id: string;
  awarded_at: number;
  sealed_contact_hash: string;
}

export interface TenderContent {
  tender_id: string;
  request_id: string;
  seller_email: string;
  price: string;
  currency: string;
  message: string;
}

function verifyRecord<T extends { type: string }>(enclaveSigningKey: Uint8Array, r: WireRecord, type: T["type"]): T {
  const bytes = decodeBytes(r.public_bytes);
  verify(enclaveSigningKey, CTX_RECORD, bytes, decodeBytes(r.enclave_sig));
  const p = parseJson(bytes) as T;
  if (p.type !== type) throw new Error("unexpected record type");
  return p;
}

function checkSealed(sealed: string | undefined, hash: string): void {
  if (sealed !== undefined && encodeBytes(sha256(decodeBytes(sealed))) !== hash) {
    throw new Error("sealed part does not match its signed hash");
  }
}

// The verify functions check the enclave signature, the record type and the
// hash of every sealed part present. They throw when a check fails. The caller
// must still compare the IDs with the ones it asked for.

export const verifyRequest = (enclaveSigningKey: Uint8Array, r: WireRecord): RequestPublic =>
  verifyRecord<RequestPublic>(enclaveSigningKey, r, "request");

export function verifyTender(enclaveSigningKey: Uint8Array, r: WireRecord): TenderPublic {
  const p = verifyRecord<TenderPublic>(enclaveSigningKey, r, "tender");
  checkSealed(r.sealed_for_buyer, p.sealed_for_buyer_hash);
  checkSealed(r.sealed_for_seller, p.sealed_for_seller_hash);
  return p;
}

export function verifyAward(enclaveSigningKey: Uint8Array, r: WireRecord): AwardPublic {
  const p = verifyRecord<AwardPublic>(enclaveSigningKey, r, "award");
  checkSealed(r.sealed_contact, p.sealed_contact_hash);
  return p;
}

function openContent(keys: UserKeys, info: string, tender: TenderPublic, sealed: string): TenderContent {
  const c = parseJson(hpkeOpen(keys.kemSeed, info, decodeBytes(sealed)).plaintext) as TenderContent;
  if (c.tender_id !== tender.tender_id || c.request_id !== tender.request_id || c.seller_email !== tender.seller_email) {
    throw new Error("tender content does not match its public part");
  }
  return c;
}

/** Decrypts sealed_for_buyer of a tender that verifyTender returned. */
export const openTenderAsBuyer = (keys: UserKeys, tender: TenderPublic, sealedForBuyer: string): TenderContent =>
  openContent(keys, INFO_SEALED_FOR_BUYER, tender, sealedForBuyer);

/** Decrypts sealed_for_seller of a tender that verifyTender returned. */
export const openTenderAsSeller = (keys: UserKeys, tender: TenderPublic, sealedForSeller: string): TenderContent =>
  openContent(keys, INFO_SEALED_FOR_SELLER, tender, sealedForSeller);

/** Decrypts sealed_contact and returns the buyer's email. */
export const openContact = (keys: UserKeys, sealedContact: string): string =>
  decodeEmail(hpkeOpen(keys.kemSeed, INFO_SEALED_CONTACT, decodeBytes(sealedContact)).plaintext);
