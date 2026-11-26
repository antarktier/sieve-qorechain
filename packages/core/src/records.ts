import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { concat, fromUtf8, lp, u32, u64, utf8 } from "./bytes.ts";
import { epochSubkeys, PROTOCOL, type EpochKey } from "./keys.ts";

export type FieldValue = string | number | boolean | null;
export type RecordFields = Record<string, FieldValue>;

export interface RecordRef {
  dbId: string;
  collection: string;
  recordId: string;
  /** Monotonic per-record revision; bound into the AAD to stop replay of old ciphertexts. */
  revision: number;
}

export interface EncryptedRecord extends RecordRef {
  epoch: number;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

export const NONCE_LENGTH = 24;

export function recordAad(ref: RecordRef, epoch: number): Uint8Array {
  return concat(
    utf8(`${PROTOCOL}/record`),
    lp(ref.dbId),
    lp(ref.collection),
    lp(ref.recordId),
    u64(ref.revision),
    u32(epoch),
  );
}

/** Canonical JSON: keys sorted so equal records encrypt equal plaintexts. */
export function canonicalFields(fields: RecordFields): string {
  const sorted: RecordFields = {};
  for (const key of Object.keys(fields).sort()) {
    const value = fields[key];
    if (value === undefined) continue;
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError(`field ${key} is not a finite number`);
    }
    sorted[key] = value as FieldValue;
  }
  return JSON.stringify(sorted);
}

export function encryptRecord(
  key: EpochKey,
  ref: RecordRef,
  fields: RecordFields,
): EncryptedRecord {
  if (ref.dbId !== key.dbId) throw new Error("record belongs to a different database");
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = xchacha20poly1305(epochSubkeys(key).record, nonce, recordAad(ref, key.epoch));
  return {
    ...ref,
    epoch: key.epoch,
    nonce,
    ciphertext: cipher.encrypt(utf8(canonicalFields(fields))),
  };
}

export function decryptRecord(key: EpochKey, record: EncryptedRecord): RecordFields {
  if (record.dbId !== key.dbId || record.epoch !== key.epoch) {
    throw new Error("wrong epoch key for record");
  }
  const cipher = xchacha20poly1305(
    epochSubkeys(key).record,
    record.nonce,
    recordAad(record, record.epoch),
  );
  const parsed: unknown = JSON.parse(fromUtf8(cipher.decrypt(record.ciphertext)));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("record plaintext is not an object");
  }
  return parsed as RecordFields;
}

/** Leaf committed in the records tree: identity, revision, epoch and ciphertext digest. */
export function recordLeaf(record: EncryptedRecord): Uint8Array {
  return concat(
    utf8(`${PROTOCOL}/record-leaf`),
    lp(record.collection),
    lp(record.recordId),
    u64(record.revision),
    u32(record.epoch),
    sha256(concat(record.nonce, record.ciphertext)),
  );
}
