import { sha256 } from "@noble/hashes/sha2.js";
import { concat, lp, u32, u64, utf8 } from "./bytes.ts";
import { PROTOCOL } from "./keys.ts";

/** Committed database state. Each version links to the previous root (hash chain). */
export interface DatabaseState {
  dbId: string;
  version: number;
  epoch: number;
  recordsRoot: Uint8Array;
  /** Leaf count of the records tree; committed so absence/boundary proofs are sound. */
  recordsCount: number;
  indexRoot: Uint8Array;
  indexCount: number;
  aclRoot: Uint8Array;
  prevStateRoot: Uint8Array;
}

export const GENESIS_PREV_ROOT = new Uint8Array(32);

export function stateRoot(state: DatabaseState): Uint8Array {
  for (const [name, root] of [
    ["recordsRoot", state.recordsRoot],
    ["indexRoot", state.indexRoot],
    ["aclRoot", state.aclRoot],
    ["prevStateRoot", state.prevStateRoot],
  ] as const) {
    if (root.length !== 32) throw new Error(`${name} must be 32 bytes`);
  }
  return sha256(
    concat(
      utf8(`${PROTOCOL}/state`),
      lp(state.dbId),
      u64(state.version),
      u32(state.epoch),
      state.recordsRoot,
      u32(state.recordsCount),
      state.indexRoot,
      u32(state.indexCount),
      state.aclRoot,
      state.prevStateRoot,
    ),
  );
}
