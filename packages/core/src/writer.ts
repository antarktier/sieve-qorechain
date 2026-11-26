import { toHex } from "./bytes.ts";
import type { EpochKey } from "./keys.ts";
import {
  decryptRecord,
  encryptRecord,
  type EncryptedRecord,
  type RecordFields,
} from "./records.ts";
import { encodePosting, tokensForRecord, tokenTag, type IndexSpec } from "./search.ts";
import type { Mutation } from "./authdb.ts";

export type WriteOp =
  | { type: "put"; recordId: string; fields: RecordFields }
  | { type: "delete"; recordId: string };

export interface WriteContext {
  dbId: string;
  collection: string;
  specs: IndexSpec[];
  /** Key for new data. */
  current: EpochKey;
  /** All epoch keys this writer holds, for removing records written in older epochs. */
  epochKeys: Map<number, EpochKey>;
  /** Verified current versions of the touched records (absent = new record). */
  existing: Map<string, EncryptedRecord>;
  /** Verified, complete posting lists (record ids) for the given tokens. */
  lists: (tokens: Uint8Array[]) => Promise<string[][]>;
}

/**
 * Turns plaintext operations into an encrypted mutation: new record ciphertexts,
 * deletions and fully re-labelled posting lists for every token whose list changes.
 * Re-labelling the whole list keeps positions dense, which is what lets readers
 * check completeness from the committed list length.
 */
export async function prepareMutation(ctx: WriteContext, ops: WriteOp[]): Promise<Mutation> {
  const tokens = new Map<string, Uint8Array>();
  const removals = new Map<string, Set<string>>();
  const additions = new Map<string, Set<string>>();
  const note = (map: Map<string, Set<string>>, token: Uint8Array, id: string) => {
    const hex = toHex(token);
    tokens.set(hex, token);
    let set = map.get(hex);
    if (!set) map.set(hex, (set = new Set()));
    set.add(id);
  };

  const mutation: Mutation = { putRecords: [], deleteRecords: [], setPostings: [] };
  const seen = new Set<string>();
  for (const op of ops) {
    if (seen.has(op.recordId)) throw new Error(`record ${op.recordId} appears twice in one update`);
    seen.add(op.recordId);
    const old = ctx.existing.get(op.recordId);
    if (old) {
      const oldKey = ctx.epochKeys.get(old.epoch);
      if (!oldKey) throw new Error(`missing epoch ${old.epoch} key to unindex ${op.recordId}`);
      for (const token of tokensForRecord(
        oldKey,
        ctx.collection,
        decryptRecord(oldKey, old),
        ctx.specs,
      )) {
        note(removals, token, op.recordId);
      }
    }
    if (op.type === "delete") {
      if (!old) throw new Error(`cannot delete missing record ${op.recordId}`);
      mutation.deleteRecords.push({ collection: ctx.collection, recordId: op.recordId });
      continue;
    }
    const ref = {
      dbId: ctx.dbId,
      collection: ctx.collection,
      recordId: op.recordId,
      revision: (old?.revision ?? 0) + 1,
    };
    mutation.putRecords.push(encryptRecord(ctx.current, ref, op.fields));
    for (const token of tokensForRecord(ctx.current, ctx.collection, op.fields, ctx.specs)) {
      note(additions, token, op.recordId);
    }
  }

  const ordered = [...tokens.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const currentLists = await ctx.lists(ordered.map(([, token]) => token));
  ordered.forEach(([hex, token], i) => {
    const ids = new Set(currentLists[i]);
    for (const id of removals.get(hex) ?? []) ids.delete(id);
    for (const id of additions.get(hex) ?? []) ids.add(id);
    const sorted = [...ids].sort();
    mutation.setPostings.push({
      tag: tokenTag(token),
      entries: sorted.map((id, position) => encodePosting(token, position, id)),
    });
  });
  return mutation;
}
