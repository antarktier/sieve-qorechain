import { describe, expect, test } from "vite-plus/test";
import {
  decodePosting,
  decryptRecord,
  deriveSubkey,
  encodePosting,
  encryptRecord,
  generateEpochKey,
  inclusionProof,
  inclusionProver,
  keywords,
  merkleRoot,
  searchToken,
  stateRoot,
  toHex,
  utf8,
  verifyInclusion,
  GENESIS_PREV_ROOT,
  EMPTY_ROOT,
} from "../src/index.ts";

describe("merkle (RFC 6962)", () => {
  test("empty tree root is SHA-256 of the empty string", () => {
    expect(toHex(merkleRoot([]))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(EMPTY_ROOT.length).toBe(32);
  });

  test("matches the RFC 6962 reference vector for leaf 0x00", () => {
    // Certificate Transparency test vector: MTH({""}) = SHA-256(0x00).
    expect(toHex(merkleRoot([new Uint8Array(0)]))).toBe(
      "6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d",
    );
  });

  test("every leaf verifies for every tree size up to 33, and tampering fails", () => {
    for (let size = 1; size <= 33; size += 1) {
      const leaves = Array.from({ length: size }, (_, i) => utf8(`leaf-${i}`));
      const root = merkleRoot(leaves);
      for (let i = 0; i < size; i += 1) {
        const proof = inclusionProof(leaves, i);
        expect(verifyInclusion(leaves[i]!, proof, root)).toBe(true);
        expect(verifyInclusion(utf8("forged"), proof, root)).toBe(false);
        if (proof.path.length > 0) {
          const path = proof.path.map((node, j) => (j === 0 ? node.map((b) => b ^ 1) : node));
          expect(verifyInclusion(leaves[i]!, { ...proof, path }, root)).toBe(false);
          expect(verifyInclusion(leaves[i]!, { ...proof, path: proof.path.slice(1) }, root)).toBe(
            false,
          );
        }
      }
    }
  });
});

describe("record encryption", () => {
  const key = generateEpochKey("db-1", 0);
  const ref = { dbId: "db-1", collection: "patients", recordId: "r1", revision: 1 };

  test("round-trips and canonicalises field order", () => {
    const sealed = encryptRecord(key, ref, { name: "Lin", age: 41 });
    expect(decryptRecord(key, sealed)).toEqual({ age: 41, name: "Lin" });
  });

  test("rejects ciphertext moved to another record id or revision", () => {
    const sealed = encryptRecord(key, ref, { name: "Lin" });
    expect(() => decryptRecord(key, { ...sealed, recordId: "r2" })).toThrow();
    expect(() => decryptRecord(key, { ...sealed, revision: 0 })).toThrow();
    const flipped = sealed.ciphertext.slice();
    flipped[0] = flipped[0]! ^ 1;
    expect(() => decryptRecord(key, { ...sealed, ciphertext: flipped })).toThrow();
  });

  test("subkeys are domain separated per purpose, database and epoch", () => {
    const other = { ...key, epoch: 1 };
    expect(toHex(deriveSubkey(key, "record"))).not.toBe(toHex(deriveSubkey(key, "index")));
    expect(toHex(deriveSubkey(key, "record"))).not.toBe(toHex(deriveSubkey(other, "record")));
  });
});

describe("searchable encryption", () => {
  const key = generateEpochKey("db-1", 0);

  test("keyword tokenizer folds case and Unicode width", () => {
    expect(keywords("Ｃardiology, cardiology  REVIEW")).toEqual(["cardiology", "review"]);
  });

  test("tokens differ by field and mode; postings decode only with the token", () => {
    const a = searchToken(key, "c", "city", "exact", "Taipei");
    const b = searchToken(key, "c", "notes", "exact", "Taipei");
    expect(toHex(a)).not.toBe(toHex(b));
    const entry = encodePosting(a, 3, "record-7");
    expect(decodePosting(a, 3, entry)).toBe("record-7");
    expect(() => decodePosting(b, 3, entry)).toThrow();
    expect(() => decodePosting(a, 4, entry)).toThrow();
  });
});

test("state root changes with every committed field", () => {
  const base = {
    dbId: "db-1",
    version: 1,
    epoch: 0,
    recordsRoot: EMPTY_ROOT,
    recordsCount: 0,
    indexRoot: EMPTY_ROOT,
    indexCount: 0,
    aclRoot: EMPTY_ROOT,
    prevStateRoot: GENESIS_PREV_ROOT,
  };
  const root = toHex(stateRoot(base));
  expect(toHex(stateRoot({ ...base, version: 2 }))).not.toBe(root);
  expect(toHex(stateRoot({ ...base, epoch: 1 }))).not.toBe(root);
  expect(toHex(stateRoot({ ...base, dbId: "db-2" }))).not.toBe(root);
});

test("rewriting a posting at the same position uses a fresh nonce", () => {
  const token = new Uint8Array(32).fill(7);
  const first = encodePosting(token, 0, "sample");
  const second = encodePosting(token, 0, "sample");
  expect(first.label).toEqual(second.label);
  expect(first.value).not.toEqual(second.value);
  expect(decodePosting(token, 0, first)).toBe("sample");
  expect(decodePosting(token, 0, second)).toBe("sample");
});

test("batch proofs match individual paths at every leaf", () => {
  for (let size = 1; size <= 32; size += 1) {
    const leaves = Array.from({ length: size }, (_, index) => Uint8Array.of(index));
    const prove = inclusionProver(leaves);
    for (let index = 0; index < size; index += 1)
      expect(prove(index)).toEqual(inclusionProof(leaves, index));
  }
});
