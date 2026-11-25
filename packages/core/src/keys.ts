import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";

import { concat, lp, u32, utf8 } from "./bytes.ts";

export const PROTOCOL = "sieve/v1";
export const KEY_LENGTH = 32;

/**
 * One epoch of a database's symmetric key material. Every epoch has its own
 * 32-byte root key; rotating to a new epoch protects data written afterwards
 * from members removed at the rotation.
 */
export interface EpochKey {
  dbId: string;
  epoch: number;
  rootKey: Uint8Array;
}

export interface EpochSubkeys {
  /** XChaCha20-Poly1305 key for record bodies. */
  record: Uint8Array;
  /** HMAC key for blind index / search tokens. */
  index: Uint8Array;
}

export function generateEpochKey(dbId: string, epoch: number): EpochKey {
  return { dbId, epoch, rootKey: randomBytes(KEY_LENGTH) };
}

/** Domain-separated HKDF-SHA-256: salt binds protocol, database and epoch. */
export function deriveSubkey(key: EpochKey, purpose: string, length = KEY_LENGTH): Uint8Array {
  if (key.rootKey.length !== KEY_LENGTH) throw new Error("epoch root key must be 32 bytes");
  const salt = sha256(concat(utf8(`${PROTOCOL}/salt`), lp(key.dbId), u32(key.epoch)));
  return hkdf(sha256, key.rootKey, salt, concat(utf8(`${PROTOCOL}/`), lp(purpose)), length);
}

export function epochSubkeys(key: EpochKey): EpochSubkeys {
  return { record: deriveSubkey(key, "record"), index: deriveSubkey(key, "index") };
}
