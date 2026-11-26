import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concat, equalBytes, fromUtf8, lp, u32, utf8 } from "./bytes.ts";
import { epochSubkeys, PROTOCOL, type EpochKey } from "./keys.ts";
import { merkleRoot } from "./merkle.ts";
import type { FieldValue, RecordFields } from "./records.ts";

/**
 * Searchable symmetric encryption in the style of Cash et al. (NDSS 2014, Pi_bas):
 * each (epoch, collection, field, value) maps to a keyed search token; postings are
 * stored under pseudorandom labels derived from the token, with record ids masked.
 * The server learns nothing about a posting list until it is given the token.
 */

export type IndexMode = "exact" | "keyword";

export interface IndexSpec {
  field: string;
  mode: IndexMode;
}

export const RECORD_ID_MAX = 64;

export function normalizeExact(value: FieldValue): string {
  if (value === null) return "null";
  return String(value).normalize("NFKC").trim();
}

/** Unicode-aware keyword tokenizer: NFKC, case-folded, letters/numbers runs, deduped. */
export function keywords(value: FieldValue): string[] {
  if (value === null) return [];
  const text = String(value).normalize("NFKC").toLocaleLowerCase("und");
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words)];
}

/** Keyed blind index token (HMAC-SHA-256). */
export function searchToken(
  key: EpochKey,
  collection: string,
  field: string,
  mode: IndexMode,
  term: string,
): Uint8Array {
  return hmac(
    sha256,
    epochSubkeys(key).index,
    concat(utf8(`${PROTOCOL}/token`), lp(collection), lp(field), lp(mode), lp(term)),
  );
}

export function tokensForRecord(
  key: EpochKey,
  collection: string,
  fields: RecordFields,
  specs: IndexSpec[],
): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const spec of specs) {
    const value = fields[spec.field];
    if (value === undefined) continue;
    const terms = spec.mode === "exact" ? [normalizeExact(value)] : keywords(value);
    for (const term of terms) out.push(searchToken(key, collection, spec.field, spec.mode, term));
  }
  return out;
}

/** Public tag a server indexes a posting list under. Derivable only from the token. */
export const tokenTag = (token: Uint8Array): Uint8Array =>
  hmac(sha256, token, utf8(`${PROTOCOL}/tag`));

export const postingLabel = (token: Uint8Array, position: number): Uint8Array =>
  hmac(sha256, token, concat(utf8(`${PROTOCOL}/label`), u32(position)));

function postingPad(token: Uint8Array, position: number, nonce: Uint8Array): Uint8Array {
  const pad = new Uint8Array(RECORD_ID_MAX + 1);
  let filled = 0;
  for (let block = 0; filled < pad.length; block += 1) {
    const chunk = hmac(
      sha256,
      token,
      concat(utf8(`${PROTOCOL}/pad`), u32(position), nonce, u32(block)),
    );
    pad.set(chunk.subarray(0, Math.min(chunk.length, pad.length - filled)), filled);
    filled += chunk.length;
  }
  return pad;
}

export interface PostingEntry {
  label: Uint8Array;
  value: Uint8Array;
}

/** Masks a record id (<= 64 UTF-8 bytes) with a token-derived one-time pad. */
export function encodePosting(token: Uint8Array, position: number, recordId: string): PostingEntry {
  const id = utf8(recordId);
  if (id.length === 0 || id.length > RECORD_ID_MAX) throw new Error("record id must be 1-64 bytes");
  const plain = new Uint8Array(RECORD_ID_MAX + 1);
  plain[0] = id.length;
  plain.set(id, 1);
  const nonce = crypto.getRandomValues(new Uint8Array(24));
  const pad = postingPad(token, position, nonce);
  return {
    label: postingLabel(token, position),
    value: concat(
      nonce,
      plain.map((byte, i) => byte ^ pad[i]!),
    ),
  };
}

export function decodePosting(token: Uint8Array, position: number, entry: PostingEntry): string {
  if (!equalBytes(entry.label, postingLabel(token, position))) {
    throw new Error(`posting ${position} label does not match token`);
  }
  const nonce = entry.value.subarray(0, 24);
  const pad = postingPad(token, position, nonce);
  const plain = entry.value.subarray(24).map((byte, i) => byte ^ pad[i]!);
  const length = plain[0]!;
  if (plain.length !== RECORD_ID_MAX + 1 || length === 0 || length > RECORD_ID_MAX) {
    throw new Error(`posting ${position} is malformed`);
  }
  return fromUtf8(plain.subarray(1, 1 + length));
}

export const postingLeaf = (entry: PostingEntry): Uint8Array => concat(entry.label, entry.value);

export function postingListRoot(entries: PostingEntry[]): Uint8Array {
  return merkleRoot(entries.map(postingLeaf));
}

/** Index tree leaf: tag, authenticated list length and the list's Merkle root. */
export function indexLeaf(tag: Uint8Array, count: number, listRoot: Uint8Array): Uint8Array {
  return concat(utf8(`${PROTOCOL}/index-leaf`), tag, u32(count), listRoot);
}
