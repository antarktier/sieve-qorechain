/**
 * Recomputes the next committed roots from a verified manifest and a mutation,
 * so a writer can sign the new state without downloading every record.
 */
import {
  compareBytes,
  indexLeafData,
  PROTOCOL,
  recordKey,
  recordLeaf,
  toHex,
  utf8,
  type Manifest,
  type Mutation,
} from "@sieve/core";

const RECORD_LEAF_PREFIX = utf8(`${PROTOCOL}/record-leaf`);
const decoder = new TextDecoder("utf-8", { fatal: true });

export interface LeafIdentity {
  collection: string;
  recordId: string;
  revision: number;
  epoch: number;
}

/** Reads the public identity fields out of a committed record leaf. */
export function parseRecordLeaf(leaf: Uint8Array): LeafIdentity {
  let at = RECORD_LEAF_PREFIX.length;
  const view = new DataView(leaf.buffer, leaf.byteOffset, leaf.byteLength);
  const take = (): string => {
    const len = view.getUint32(at);
    at += 4;
    const s = decoder.decode(leaf.subarray(at, at + len));
    at += len;
    return s;
  };
  const collection = take();
  const recordId = take();
  const revision = Number(view.getBigUint64(at));
  at += 8;
  const epoch = view.getUint32(at);
  return { collection, recordId, revision, epoch };
}

export function manifestAfter(manifest: Manifest, mutation: Mutation): Manifest {
  const records = new Map<string, Uint8Array>();
  for (const leaf of manifest.recordLeaves) {
    const id = parseRecordLeaf(leaf);
    records.set(recordKey(id.collection, id.recordId), leaf);
  }
  for (const d of mutation.deleteRecords) {
    if (!records.delete(recordKey(d.collection, d.recordId))) {
      throw new Error(`cannot delete missing record ${d.collection}/${d.recordId}`);
    }
  }
  for (const r of mutation.putRecords)
    records.set(recordKey(r.collection, r.recordId), recordLeaf(r));

  const index = new Map(manifest.indexLeaves.map((l) => [toHex(l.tag), l]));
  for (const list of mutation.setPostings) {
    if (list.entries.length === 0) index.delete(toHex(list.tag));
    else index.set(toHex(list.tag), indexLeafData(list));
  }
  return {
    recordLeaves: [...records.entries()]
      .map(([key, leaf]) => ({ key: utf8(key), leaf }))
      .sort((a, b) => compareBytes(a.key, b.key))
      .map((x) => x.leaf),
    indexLeaves: [...index.values()].sort((a, b) => compareBytes(a.tag, b.tag)),
  };
}
