/**
 * JSON wire codec between the browser engine and the Sieve service.
 * Bytes travel as lowercase hex (no 0x). Every decoder validates shape, so a
 * malformed or hostile response fails here instead of deep in verification.
 */
import {
  fromHex,
  toHex,
  type DatabaseState,
  type EncryptedRecord,
  type InclusionProof,
  type IndexEntry,
  type IndexLeafData,
  type Manifest,
  type Mutation,
  type PostingEntry,
  type QueryAnswer,
  type RecordWithProof,
  type TokenAnswer,
} from "@sieve/core";

export class WireError extends Error {
  override name = "WireError";
}

type Json = unknown;

function obj(value: Json, what: string): Record<string, Json> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new WireError(`${what} must be an object`);
  }
  return value as Record<string, Json>;
}

function arr(value: Json, what: string): Json[] {
  if (!Array.isArray(value)) throw new WireError(`${what} must be an array`);
  return value;
}

export function str(value: Json, what: string): string {
  if (typeof value !== "string") throw new WireError(`${what} must be a string`);
  return value;
}

export function int(value: Json, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new WireError(`${what} must be a non-negative integer`);
  }
  return value;
}

export function bytes(value: Json, what: string, length?: number): Uint8Array {
  const text = str(value, what);
  let out: Uint8Array;
  try {
    out = fromHex(text);
  } catch {
    throw new WireError(`${what} must be hex`);
  }
  if (length !== undefined && out.length !== length) {
    throw new WireError(`${what} must be ${length} bytes`);
  }
  return out;
}

export const hex = (value: Uint8Array): string => toHex(value);

// ------------------------------------------------------------------ state

export interface WireState {
  dbId: string;
  version: number;
  epoch: number;
  recordsRoot: string;
  recordsCount: number;
  indexRoot: string;
  indexCount: number;
  aclRoot: string;
  prevStateRoot: string;
}

export const encodeState = (s: DatabaseState): WireState => ({
  dbId: s.dbId,
  version: s.version,
  epoch: s.epoch,
  recordsRoot: hex(s.recordsRoot),
  recordsCount: s.recordsCount,
  indexRoot: hex(s.indexRoot),
  indexCount: s.indexCount,
  aclRoot: hex(s.aclRoot),
  prevStateRoot: hex(s.prevStateRoot),
});

export function decodeState(value: Json): DatabaseState {
  const o = obj(value, "state");
  return {
    dbId: str(o.dbId, "state.dbId"),
    version: int(o.version, "state.version"),
    epoch: int(o.epoch, "state.epoch"),
    recordsRoot: bytes(o.recordsRoot, "state.recordsRoot", 32),
    recordsCount: int(o.recordsCount, "state.recordsCount"),
    indexRoot: bytes(o.indexRoot, "state.indexRoot", 32),
    indexCount: int(o.indexCount, "state.indexCount"),
    aclRoot: bytes(o.aclRoot, "state.aclRoot", 32),
    prevStateRoot: bytes(o.prevStateRoot, "state.prevStateRoot", 32),
  };
}

// ----------------------------------------------------------------- proofs

export interface WireProof {
  index: number;
  size: number;
  path: string[];
}

export const encodeProof = (p: InclusionProof): WireProof => ({
  index: p.index,
  size: p.size,
  path: p.path.map(hex),
});

export function decodeProof(value: Json): InclusionProof {
  const o = obj(value, "proof");
  return {
    index: int(o.index, "proof.index"),
    size: int(o.size, "proof.size"),
    path: arr(o.path, "proof.path").map((p) => bytes(p, "proof.path[]", 32)),
  };
}

// ---------------------------------------------------------------- records

export interface WireRecord {
  dbId: string;
  collection: string;
  recordId: string;
  revision: number;
  epoch: number;
  nonce: string;
  ciphertext: string;
}

export const encodeRecord = (r: EncryptedRecord): WireRecord => ({
  dbId: r.dbId,
  collection: r.collection,
  recordId: r.recordId,
  revision: r.revision,
  epoch: r.epoch,
  nonce: hex(r.nonce),
  ciphertext: hex(r.ciphertext),
});

export function decodeRecord(value: Json): EncryptedRecord {
  const o = obj(value, "record");
  return {
    dbId: str(o.dbId, "record.dbId"),
    collection: str(o.collection, "record.collection"),
    recordId: str(o.recordId, "record.recordId"),
    revision: int(o.revision, "record.revision"),
    epoch: int(o.epoch, "record.epoch"),
    nonce: bytes(o.nonce, "record.nonce", 24),
    ciphertext: bytes(o.ciphertext, "record.ciphertext"),
  };
}

export interface WireRecordWithProof {
  record: WireRecord;
  proof: WireProof;
}

export const encodeRecordWithProof = (r: RecordWithProof): WireRecordWithProof => ({
  record: encodeRecord(r.record),
  proof: encodeProof(r.proof),
});

export function decodeRecordWithProof(value: Json): RecordWithProof {
  const o = obj(value, "recordWithProof");
  return { record: decodeRecord(o.record), proof: decodeProof(o.proof) };
}

// ---------------------------------------------------------------- postings

export interface WirePosting {
  label: string;
  value: string;
}

const encodePosting = (p: PostingEntry): WirePosting => ({
  label: hex(p.label),
  value: hex(p.value),
});

function decodePosting(value: Json): PostingEntry {
  const o = obj(value, "posting");
  return { label: bytes(o.label, "posting.label", 32), value: bytes(o.value, "posting.value") };
}

export interface WireIndexLeaf {
  tag: string;
  count: number;
  listRoot: string;
}

export const encodeIndexLeaf = (l: IndexLeafData): WireIndexLeaf => ({
  tag: hex(l.tag),
  count: l.count,
  listRoot: hex(l.listRoot),
});

export function decodeIndexLeaf(value: Json): IndexLeafData {
  const o = obj(value, "indexLeaf");
  return {
    tag: bytes(o.tag, "indexLeaf.tag", 32),
    count: int(o.count, "indexLeaf.count"),
    listRoot: bytes(o.listRoot, "indexLeaf.listRoot", 32),
  };
}

export interface WireIndexEntry {
  tag: string;
  entries: WirePosting[];
}

const encodeIndexEntry = (e: IndexEntry): WireIndexEntry => ({
  tag: hex(e.tag),
  entries: e.entries.map(encodePosting),
});

function decodeIndexEntry(value: Json): IndexEntry {
  const o = obj(value, "indexEntry");
  return {
    tag: bytes(o.tag, "indexEntry.tag", 32),
    entries: arr(o.entries, "indexEntry.entries").map(decodePosting),
  };
}

// ---------------------------------------------------------------- manifest

export interface WireManifest {
  recordLeaves: string[];
  indexLeaves: WireIndexLeaf[];
}

export const encodeManifest = (m: Manifest): WireManifest => ({
  recordLeaves: m.recordLeaves.map(hex),
  indexLeaves: m.indexLeaves.map(encodeIndexLeaf),
});

export function decodeManifest(value: Json): Manifest {
  const o = obj(value, "manifest");
  return {
    recordLeaves: arr(o.recordLeaves, "manifest.recordLeaves").map((l) => bytes(l, "recordLeaf")),
    indexLeaves: arr(o.indexLeaves, "manifest.indexLeaves").map(decodeIndexLeaf),
  };
}

// ---------------------------------------------------------------- mutation

export interface WireMutation {
  putRecords: WireRecord[];
  deleteRecords: { collection: string; recordId: string }[];
  setPostings: WireIndexEntry[];
}

export const encodeMutation = (m: Mutation): WireMutation => ({
  putRecords: m.putRecords.map(encodeRecord),
  deleteRecords: m.deleteRecords.map((d) => ({ collection: d.collection, recordId: d.recordId })),
  setPostings: m.setPostings.map(encodeIndexEntry),
});

export function decodeMutation(value: Json): Mutation {
  const o = obj(value, "mutation");
  return {
    putRecords: arr(o.putRecords, "mutation.putRecords").map(decodeRecord),
    deleteRecords: arr(o.deleteRecords, "mutation.deleteRecords").map((d) => {
      const x = obj(d, "deleteRecord");
      return { collection: str(x.collection, "collection"), recordId: str(x.recordId, "recordId") };
    }),
    setPostings: arr(o.setPostings, "mutation.setPostings").map(decodeIndexEntry),
  };
}

// ------------------------------------------------------------------ query

export type WireTokenAnswer =
  | { kind: "present"; leafIndex: WireProof; entries: WirePosting[] }
  | {
      kind: "absent";
      left?: { leaf: WireIndexLeaf; proof: WireProof };
      right?: { leaf: WireIndexLeaf; proof: WireProof };
    };

export interface WireQueryAnswer {
  tokens: WireTokenAnswer[];
  records: WireRecordWithProof[];
}

const encodeSide = (s: { leaf: IndexLeafData; proof: InclusionProof } | undefined) =>
  s ? { leaf: encodeIndexLeaf(s.leaf), proof: encodeProof(s.proof) } : undefined;

export const encodeQueryAnswer = (a: QueryAnswer): WireQueryAnswer => ({
  tokens: a.tokens.map((t): WireTokenAnswer => {
    if (t.kind === "present") {
      return {
        kind: "present",
        leafIndex: encodeProof(t.leafIndex),
        entries: t.entries.map(encodePosting),
      };
    }
    const out: WireTokenAnswer = { kind: "absent" };
    const left = encodeSide(t.left);
    const right = encodeSide(t.right);
    if (left) out.left = left;
    if (right) out.right = right;
    return out;
  }),
  records: a.records.map(encodeRecordWithProof),
});

function decodeSide(value: Json): { leaf: IndexLeafData; proof: InclusionProof } | undefined {
  if (value === undefined || value === null) return undefined;
  const o = obj(value, "absence neighbour");
  return { leaf: decodeIndexLeaf(o.leaf), proof: decodeProof(o.proof) };
}

export function decodeQueryAnswer(value: Json): QueryAnswer {
  const o = obj(value, "answer");
  return {
    tokens: arr(o.tokens, "answer.tokens").map((t): TokenAnswer => {
      const x = obj(t, "tokenAnswer");
      if (x.kind === "present") {
        return {
          kind: "present",
          leafIndex: decodeProof(x.leafIndex),
          entries: arr(x.entries, "tokenAnswer.entries").map(decodePosting),
        };
      }
      if (x.kind !== "absent") throw new WireError("tokenAnswer.kind must be present or absent");
      const out: TokenAnswer = { kind: "absent" };
      const left = decodeSide(x.left);
      const right = decodeSide(x.right);
      if (left) out.left = left;
      if (right) out.right = right;
      return out;
    }),
    records: arr(o.records, "answer.records").map(decodeRecordWithProof),
  };
}

export { arr, obj };
