import { decodeBytes } from "../protocol/index.ts";

/** The JSON file embedded at build time. No setting is read when the app runs. */
export interface Config {
  /** Origin of the operator service. */
  operator_url: string;
  /** Google OAuth client of type Desktop app. */
  google_client_id: string;
  /** Google issues one for a Desktop app client and asks for it. It is not confidential in this client type. */
  google_client_secret?: string;
  /** The public key file that the enclave service writes. */
  enclave_public_keys: { kem_public_key: string; signing_public_key: string };
}

const isLocal = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host);

/** Throws when the build configuration is unusable. */
export function checkConfig(config: Config): Config {
  const known = ["operator_url", "google_client_id", "google_client_secret", "enclave_public_keys"];
  for (const key of Object.keys(config)) if (!known.includes(key)) throw new Error(`unknown setting ${key}`);

  const url = new URL(config.operator_url);
  if (url.href !== `${url.origin}/`) throw new Error("operator_url must have no path, query or user");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal(url.hostname))) {
    throw new Error("operator_url must use https unless it is a local address");
  }
  if (!config.google_client_id) throw new Error("google_client_id is not set");
  const keys = config.enclave_public_keys;
  if (decodeBytes(keys.kem_public_key).length !== 1184 || decodeBytes(keys.signing_public_key).length !== 1952) {
    throw new Error("enclave_public_keys has a key of the wrong size");
  }
  return config;
}
