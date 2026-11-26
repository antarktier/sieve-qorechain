import { compareBytes, equalBytes, fromUtf8, toHex, utf8 } from "./bytes.ts";
import { PROTOCOL } from "./keys.ts";
import {
  inclusionProof,
  inclusionProver,
  merkleRoot,
  verifyInclusion,
  type InclusionProof,
} from "./merkle.ts";
import { recordLeaf, type EncryptedRecord } from "./records.ts";
import {
  decodePosting,
  indexLeaf,
  postingListRoot,
  tokenTag,
  type PostingEntry,
} from "./search.ts";

/**
 * Authenticated encrypted database snapshot. The same code runs on the untrusted
 * server (to answer queries and build proofs) and on the client (to recompute
 * roots when it prepares a signed update). Clients never trust a snapshot: they
 * verify every answer against roots taken from a signed, on-chain commitment.
 */

export const recordKey = (collection: string, recordId: string): string =>
  `${collection}\u0000${recordId}`;

export interface IndexEntry {
  tag: Uint8Array;
  entries: PostingEntry[];
}

export interface Snapshot {
  records: Map<string, EncryptedRecord>;
  /** Posting lists keyed by hex tag. Empty lists are removed. */
  postings: Map<string, IndexEntry>;
}

export const emptySnapshot = (): Snapshot => ({ records: new Map(), postings: new Map() });

const keyOrder = (
  a: { collection: string; recordId: string },
  b: { collection: string; recordId: string },
) =>
  compareBytes(
    utf8(recordKey(a.collection, a.recordId)),
    utf8(recordKey(b.collection, b.recordId)),
  );

export function sortedRecords(snapshot: Snapshot): EncryptedRecord[] {
  return [...snapshot.records.values()].sort(keyOrder);
}

export function sortedIndex(snapshot: Snapshot): IndexEntry[] {
  return [...snapshot.postings.values()].sort((a, b) => compareBytes(a.tag, b.tag));
}

export interface IndexLeafData {
  tag: Uint8Array;
  count: number;
  listRoot: Uint8Array;
}

export const indexLeafData = (entry: IndexEntry): IndexLeafData => ({
  tag: entry.tag,
  count: entry.entries.length,
  listRoot: postingListRoot(entry.entries),
});

const leafBytes = (leaf: IndexLeafData): Uint8Array =>
  indexLeaf(leaf.tag, leaf.count, leaf.listRoot);

export interface Roots {
  recordsRoot: Uint8Array;
  recordsCount: number;
  indexRoot: Uint8Array;
  indexCount: number;
}

/** Public manifest: everything needed to recompute roots, no plaintext or tokens. */
export interface Manifest {
  /** Sorted record leaves (see `recordLeaf`); collection, id, revision and epoch are readable. */
  recordLeaves: Uint8Array[];
  indexLeaves: IndexLeafData[];
}

export function manifestOf(snapshot: Snapshot): Manifest {
  return {
    recordLeaves: sortedRecords(snapshot).map(recordLeaf),
    indexLeaves: sortedIndex(snapshot).map(indexLeafData),
  };
}

export function rootsOfManifest(manifest: Manifest): Roots {
  return {
    recordsRoot: merkleRoot(manifest.recordLeaves),
    recordsCount: manifest.recordLeaves.length,
    indexRoot: merkleRoot(manifest.indexLeaves.map(leafBytes)),
    indexCount: manifest.indexLeaves.length,
  };
}

export const rootsOf = (snapshot: Snapshot): Roots => rootsOfManifest(manifestOf(snapshot));

// ---------------------------------------------------------------- mutations

export interface Mutation {
  putRecords: EncryptedRecord[];
  deleteRecords: { collection: string; recordId: string }[];
  /** Replaces whole posting lists; an empty `entries` removes the list. */
  setPostings: IndexEntry[];
}

export function applyMutation(snapshot: Snapshot, mutation: Mutation): Snapshot {
  const records = new Map(snapshot.records);
  const postings = new Map(snapshot.postings);
  for (const ref of mutation.deleteRecords) {
    if (!records.delete(recordKey(ref.collection, ref.recordId))) {
      throw new Error(`cannot delete missing record ${ref.collection}/${ref.recordId}`);
    }
  }
  for (const record of mutation.putRecords) {
    const key = recordKey(record.collection, record.recordId);
    const previous = records.get(key);
    if (previous && record.revision <= previous.revision) {
      throw new Error(`record ${key} revision must increase (was ${previous.revision})`);
    }
    records.set(key, record);
  }
  for (const list of mutation.setPostings) {
    if (list.tag.length !== 32) throw new Error("posting tag must be 32 bytes");
    const hex = toHex(list.tag);
    if (list.entries.length === 0) postings.delete(hex);
    else postings.set(hex, list);
  }
  return { records, postings };
}

// ------------------------------------------------------------------ queries

export interface RecordWithProof {
  record: EncryptedRecord;
  proof: InclusionProof;
}

export type TokenAnswer =
  | { kind: "present"; leafIndex: InclusionProof; entries: PostingEntry[] }
  | {
      kind: "absent";
      /** Neighbouring leaves that bracket the tag in the sorted index tree. */
      left?: { leaf: IndexLeafData; proof: InclusionProof };
      right?: { leaf: IndexLeafData; proof: InclusionProof };
    };

export interface QueryAnswer {
  tokens: TokenAnswer[];
  records: RecordWithProof[];
}

/** Server side: answers a query for search tokens. Learns the tokens' posting lists. */
export function answerQuery(
  snapshot: Snapshot,
  tokens: Uint8Array[],
  collection?: string,
): QueryAnswer {
  const index = sortedIndex(snapshot);
  const leaves = index.map((entry) => leafBytes(indexLeafData(entry)));
  const recordList = sortedRecords(snapshot);
  const proveRecord = inclusionProver(recordList.map(recordLeaf));
  const proveIndex = inclusionProver(leaves);
  const recordPos = new Map(recordList.map((r, i) => [recordKey(r.collection, r.recordId), i]));
  const wanted = new Map<number, RecordWithProof>();

  const answers = tokens.map((token): TokenAnswer => {
    const tag = tokenTag(token);
    let lo = 0;
    let hi = index.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compareBytes(index[mid]!.tag, tag) < 0) lo = mid + 1;
      else hi = mid;
    }
    const hit = index[lo];
    if (hit && equalBytes(hit.tag, tag)) {
      hit.entries.forEach((entry, position) => {
        const id = decodePosting(token, position, entry);
        if (collection !== undefined) {
          const i = recordPos.get(recordKey(collection, id));
          if (i !== undefined && !wanted.has(i))
            wanted.set(i, { record: recordList[i]!, proof: proveRecord(i) });
        } else {
          for (const [key, i] of recordPos) {
            if (key.endsWith(`\u0000${id}`) && !wanted.has(i))
              wanted.set(i, { record: recordList[i]!, proof: proveRecord(i) });
          }
        }
      });
      return { kind: "present", leafIndex: proveIndex(lo), entries: hit.entries };
    }
    const at = (i: number) =>
      i >= 0 && i < index.length
        ? { leaf: indexLeafData(index[i]!), proof: proveIndex(i) }
        : undefined;
    return { kind: "absent", left: at(lo - 1), right: at(lo) };
  });
  return { tokens: answers, records: [...wanted.values()] };
}

// ------------------------------------------------------------- verification

export class VerificationError extends Error {
  override name = "VerificationError";
}

export interface VerifiedToken {
  recordIds: string[];
  /** True when the token has no posting list and absence was proven. */
  provenAbsent: boolean;
}

/**
 * Client side: checks membership and completeness of every posting list against
 * the committed index root, and every returned record against the records root.
 * Throws VerificationError on any omission, substitution or forgery.
 */
export function verifyQuery(
  roots: Roots,
  tokens: Uint8Array[],
  answer: QueryAnswer,
  collection: string,
): { perToken: VerifiedToken[]; records: Map<string, EncryptedRecord> } {
  if (answer.tokens.length !== tokens.length) throw new VerificationError("answer count mismatch");
  const perToken = tokens.map((token, i): VerifiedToken => {
    const tag = tokenTag(token);
    const reply = answer.tokens[i]!;
    if (reply.kind === "present") {
      const leaf = leafBytes({
        tag,
        count: reply.entries.length,
        listRoot: postingListRoot(reply.entries),
      });
      if (reply.leafIndex.size !== roots.indexCount) {
        throw new VerificationError("index proof size differs from committed index size");
      }
      if (!verifyInclusion(leaf, reply.leafIndex, roots.indexRoot)) {
        throw new VerificationError("posting list is incomplete or not in the committed index");
      }
      let ids: string[];
      try {
        ids = reply.entries.map((entry, position) => decodePosting(token, position, entry));
      } catch (error) {
        throw new VerificationError(`posting list does not match token: ${String(error)}`);
      }
      return { recordIds: ids, provenAbsent: false };
    }
    const { left, right } = reply;
    const check = (side: { leaf: IndexLeafData; proof: InclusionProof }) => {
      if (
        side.proof.size !== roots.indexCount ||
        !verifyInclusion(leafBytes(side.leaf), side.proof, roots.indexRoot)
      ) {
        throw new VerificationError("absence neighbour is not in the committed index");
      }
    };
    if (left) check(left);
    if (right) check(right);
    if (left && compareBytes(left.leaf.tag, tag) >= 0)
      throw new VerificationError("left neighbour not below tag");
    if (right && compareBytes(right.leaf.tag, tag) <= 0)
      throw new VerificationError("right neighbour not above tag");
    const leftIndex = left ? left.proof.index : -1;
    const rightIndex = right ? right.proof.index : roots.indexCount;
    if (rightIndex !== leftIndex + 1)
      throw new VerificationError("absence neighbours are not adjacent");
    return { recordIds: [], provenAbsent: true };
  });

  const records = new Map<string, EncryptedRecord>();
  for (const { record, proof } of answer.records) {
    if (
      proof.size !== roots.recordsCount ||
      !verifyInclusion(recordLeaf(record), proof, roots.recordsRoot)
    ) {
      throw new VerificationError(`record ${record.recordId} is not in the committed state`);
    }
    if (record.collection === collection) records.set(record.recordId, record);
  }
  for (const token of perToken) {
    for (const id of token.recordIds) {
      if (!records.has(id)) throw new VerificationError(`server omitted matching record ${id}`);
    }
  }
  return { perToken, records };
}

/** Fetching one record by id with a proof (or verified absence via the manifest). */
export function proveRecord(
  snapshot: Snapshot,
  collection: string,
  recordId: string,
): RecordWithProof | undefined {
  const list = sortedRecords(snapshot);
  const i = list.findIndex((r) => r.collection === collection && r.recordId === recordId);
  if (i < 0) return undefined;
  return { record: list[i]!, proof: inclusionProof(list.map(recordLeaf), i) };
}

export function verifyManifest(manifest: Manifest, roots: Roots): void {
  const actual = rootsOfManifest(manifest);
  if (
    !equalBytes(actual.recordsRoot, roots.recordsRoot) ||
    !equalBytes(actual.indexRoot, roots.indexRoot) ||
    actual.recordsCount !== roots.recordsCount ||
    actual.indexCount !== roots.indexCount
  ) {
    throw new VerificationError("manifest does not match committed roots");
  }
  const ids = manifest.recordLeaves.map(parseRecordLeaf);
  for (let i = 1; i < ids.length; i += 1) {
    if (keyOrder(ids[i - 1]!, ids[i]!) >= 0) {
      throw new VerificationError("manifest records are not strictly sorted");
    }
  }
  for (let i = 1; i < manifest.indexLeaves.length; i += 1) {
    if (compareBytes(manifest.indexLeaves[i - 1]!.tag, manifest.indexLeaves[i]!.tag) >= 0) {
      throw new VerificationError("index leaves are not strictly sorted");
    }
  }
}

/** Client side: applies a mutation to a verified manifest to compute the next roots. */
export function applyMutationToManifest(manifest: Manifest, mutation: Mutation): Manifest {
  const records = new Map<string, { id: LeafIdentity; leaf: Uint8Array }>();
  for (const leaf of manifest.recordLeaves) {
    const id = parseRecordLeaf(leaf);
    records.set(recordKey(id.collection, id.recordId), { id, leaf });
  }
  for (const ref of mutation.deleteRecords) {
    if (!records.delete(recordKey(ref.collection, ref.recordId))) {
      throw new Error(`cannot delete missing record ${ref.collection}/${ref.recordId}`);
    }
  }
  for (const record of mutation.putRecords) {
    const key = recordKey(record.collection, record.recordId);
    const previous = records.get(key);
    if (previous && record.revision <= previous.id.revision) {
      throw new Error(
        `record ${record.collection}/${record.recordId} revision must increase (was ${previous.id.revision})`,
      );
    }
    const leaf = recordLeaf(record);
    records.set(key, { id: parseRecordLeaf(leaf), leaf });
  }
  const index = new Map(manifest.indexLeaves.map((l) => [toHex(l.tag), l]));
  for (const list of mutation.setPostings) {
    if (list.tag.length !== 32) throw new Error("posting tag must be 32 bytes");
    if (list.entries.length === 0) index.delete(toHex(list.tag));
    else index.set(toHex(list.tag), indexLeafData(list));
  }
  return {
    recordLeaves: [...records.values()].sort((a, b) => keyOrder(a.id, b.id)).map((r) => r.leaf),
    indexLeaves: [...index.values()].sort((a, b) => compareBytes(a.tag, b.tag)),
  };
}

export interface LeafIdentity {
  collection: string;
  recordId: string;
  revision: number;
  epoch: number;
}

const RECORD_LEAF_PREFIX = utf8(`${PROTOCOL}/record-leaf`);

/** Reads the public identity fields out of a committed record leaf. */
export function parseRecordLeaf(leaf: Uint8Array): LeafIdentity {
  if (!equalBytes(leaf.subarray(0, RECORD_LEAF_PREFIX.length), RECORD_LEAF_PREFIX))
    throw new Error("not a record leaf");
  const view = new DataView(leaf.buffer, leaf.byteOffset, leaf.byteLength);
  let at = RECORD_LEAF_PREFIX.length;
  const take = (): string => {
    const length = view.getUint32(at);
    at += 4;
    const text = fromUtf8(leaf.subarray(at, at + length));
    at += length;
    return text;
  };
  const collection = take();
  const recordId = take();
  const revision = Number(view.getBigUint64(at));
  const epoch = view.getUint32(at + 8);
  if (at + 12 + 32 !== leaf.length) throw new Error("malformed record leaf");
  return { collection, recordId, revision, epoch };
}

/** Storage-backed view used by a server that does not hold the whole snapshot in memory. */
export interface StoredView {
  manifest: Manifest;
  /** Posting entries for the given hex tags (only tags present in the manifest are asked for). */
  postings(tags: string[]): Promise<Map<string, PostingEntry[]>>;
  /** Encrypted records for (collection, recordId) keys built with `recordKey`. */
  records(keys: string[]): Promise<Map<string, EncryptedRecord>>;
}

/**
 * Server side, storage-backed version of `answerQuery`: same answer, but loads only
 * the posting lists and records the tokens reach.
 */
export async function answerQueryFrom(
  view: StoredView,
  collection: string,
  tokens: Uint8Array[],
): Promise<QueryAnswer> {
  const { indexLeaves, recordLeaves } = view.manifest;
  const leaves = indexLeaves.map(leafBytes);
  const positions = tokens.map((token) => {
    const tag = tokenTag(token);
    let lo = 0;
    let hi = indexLeaves.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compareBytes(indexLeaves[mid]!.tag, tag) < 0) lo = mid + 1;
      else hi = mid;
    }
    const hit = indexLeaves[lo] && equalBytes(indexLeaves[lo]!.tag, tag);
    return { token, lo, hit };
  });
  const entries = await view.postings(
    positions.filter((p) => p.hit).map((p) => toHex(indexLeaves[p.lo]!.tag)),
  );
  const ids = new Set<string>();
  const answers = positions.map(({ token, lo, hit }): TokenAnswer => {
    if (hit) {
      const list = entries.get(toHex(indexLeaves[lo]!.tag));
      if (!list) throw new Error("posting list missing from storage");
      list.forEach((entry, position) => ids.add(decodePosting(token, position, entry)));
      return { kind: "present", leafIndex: inclusionProof(leaves, lo), entries: list };
    }
    const at = (i: number) =>
      i >= 0 && i < indexLeaves.length
        ? { leaf: indexLeaves[i]!, proof: inclusionProof(leaves, i) }
        : undefined;
    return { kind: "absent", left: at(lo - 1), right: at(lo) };
  });
  const keyIndex = new Map(
    recordLeaves.map((leaf, i) => {
      const id = parseRecordLeaf(leaf);
      return [recordKey(id.collection, id.recordId), i] as const;
    }),
  );
  const wanted = [...ids].map((id) => recordKey(collection, id)).filter((key) => keyIndex.has(key));
  const loaded = await view.records(wanted);
  const records: RecordWithProof[] = wanted.map((key) => {
    const record = loaded.get(key);
    if (!record) throw new Error(`record ${key} missing from storage`);
    return { record, proof: inclusionProof(recordLeaves, keyIndex.get(key)!) };
  });
  return { tokens: answers, records };
}
