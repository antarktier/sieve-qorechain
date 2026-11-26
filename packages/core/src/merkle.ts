import { sha256 } from "@noble/hashes/sha2.js";
import { concat, equalBytes } from "./bytes.ts";

/**
 * RFC 6962 (Certificate Transparency) Merkle tree hashing over SHA-256.
 * Leaves are prefixed with 0x00 and interior nodes with 0x01, so a leaf can
 * never be passed off as an interior node (second-preimage resistance).
 */
const LEAF = Uint8Array.of(0x00);
const NODE = Uint8Array.of(0x01);

export const EMPTY_ROOT: Uint8Array = sha256(new Uint8Array(0));
export const leafHash = (data: Uint8Array): Uint8Array => sha256(concat(LEAF, data));
export const nodeHash = (left: Uint8Array, right: Uint8Array): Uint8Array =>
  sha256(concat(NODE, left, right));

function largestPowerOfTwoBelow(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

function rootOfHashes(hashes: Uint8Array[]): Uint8Array {
  if (hashes.length === 0) return EMPTY_ROOT;
  if (hashes.length === 1) return hashes[0]!;
  const k = largestPowerOfTwoBelow(hashes.length);
  return nodeHash(rootOfHashes(hashes.slice(0, k)), rootOfHashes(hashes.slice(k)));
}

export function merkleRoot(leaves: Uint8Array[]): Uint8Array {
  return rootOfHashes(leaves.map(leafHash));
}

/** Audit path for leaf `index` (RFC 6962 section 2.1.1), bottom-up. */
function pathOf(index: number, hashes: Uint8Array[]): Uint8Array[] {
  if (hashes.length <= 1) return [];
  const k = largestPowerOfTwoBelow(hashes.length);
  if (index < k) return [...pathOf(index, hashes.slice(0, k)), rootOfHashes(hashes.slice(k))];
  return [...pathOf(index - k, hashes.slice(k)), rootOfHashes(hashes.slice(0, k))];
}

export interface InclusionProof {
  index: number;
  size: number;
  path: Uint8Array[];
}

export function inclusionProof(leaves: Uint8Array[], index: number): InclusionProof {
  if (!Number.isInteger(index) || index < 0 || index >= leaves.length) {
    throw new RangeError(`leaf index ${index} outside tree of ${leaves.length}`);
  }
  return { index, size: leaves.length, path: pathOf(index, leaves.map(leafHash)) };
}

/** Precompute subtree hashes when producing more than one proof from the same snapshot. */
export function inclusionProver(leaves: Uint8Array[]): (index: number) => InclusionProof {
  const hashes = new Map<number, Map<number, Uint8Array>>();
  function populate(start: number, size: number): Uint8Array {
    const hash =
      size === 1
        ? leafHash(leaves[start]!)
        : (() => {
            const split = largestPowerOfTwoBelow(size);
            return nodeHash(populate(start, split), populate(start + split, size - split));
          })();
    let ranges = hashes.get(start);
    if (!ranges) hashes.set(start, (ranges = new Map()));
    ranges.set(size, hash);
    return hash;
  }
  if (leaves.length) populate(0, leaves.length);
  return (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= leaves.length)
      throw new RangeError("Leaf index outside tree");
    let start = 0;
    let size = leaves.length;
    const path: Uint8Array[] = [];
    while (size > 1) {
      const split = largestPowerOfTwoBelow(size);
      if (index < start + split) {
        path.push(hashes.get(start + split)!.get(size - split)!);
        size = split;
      } else {
        path.push(hashes.get(start)!.get(split)!);
        start += split;
        size -= split;
      }
    }
    return { index, size: leaves.length, path: path.reverse() };
  };
}

/** Recomputes the root from a leaf and its audit path (RFC 9162 section 2.1.3.2). */
export function rootFromProof(leaf: Uint8Array, proof: InclusionProof): Uint8Array {
  const { index, size, path } = proof;
  if (!Number.isInteger(index) || !Number.isInteger(size) || index < 0 || index >= size) {
    throw new Error("inclusion proof index outside tree");
  }
  let fn = index;
  let sn = size - 1;
  let hash = leafHash(leaf);
  for (const sibling of path) {
    if (sn === 0) throw new Error("inclusion proof too long");
    if (fn % 2 === 1 || fn === sn) {
      hash = nodeHash(sibling, hash);
      while (fn % 2 === 0 && fn !== 0) {
        fn >>= 1;
        sn >>= 1;
      }
    } else {
      hash = nodeHash(hash, sibling);
    }
    fn >>= 1;
    sn >>= 1;
  }
  if (sn !== 0) throw new Error("inclusion proof too short");
  return hash;
}

export function verifyInclusion(
  leaf: Uint8Array,
  proof: InclusionProof,
  root: Uint8Array,
): boolean {
  try {
    return equalBytes(rootFromProof(leaf, proof), root);
  } catch {
    return false;
  }
}
