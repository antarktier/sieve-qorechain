import { fromHex, toHex } from "./bytes.ts";
import type { KeyEnvelope, Member, Role } from "./acl.ts";
import type { IndexEntry, IndexLeafData, Manifest, Mutation, QueryAnswer, RecordWithProof, TokenAnswer } from "./authdb.ts";
import type { InclusionProof } from "./merkle.ts";
import type { EncryptedRecord } from "./records.ts";
import type { PostingEntry } from "./search.ts";
import type { DatabaseState } from "./state.ts";
import type { SignedUpdate } from "./update.ts";

/** JSON wire format: all byte strings are lowercase hex without 0x. */
type Hex = string;

export interface WireState {
  dbId: string;
  version: number;
  epoch: number;
  recordsRoot: Hex;
  recordsCount: number;
  indexRoot: Hex;
  indexCount: number;
  aclRoot: Hex;
  prevStateRoot: Hex;
}
export interface WireRecord {
  dbId: string;
  collection: string;
  recordId: string;
  revision: number;
  epoch: number;
  nonce: Hex;
  ciphertext: Hex;
}
export interface WirePosting { label: Hex; value: Hex }
export interface WireIndexEntry { tag: Hex; entries: WirePosting[] }
export interface WireMutation {
  putRecords: WireRecord[];
  deleteRecords: { collection: string; recordId: string }[];
  setPostings: WireIndexEntry[];
}
export interface WireProof { index: number; size: number; path: Hex[] }
export interface WireRecordWithProof { record: WireRecord; proof: WireProof }
export interface WireLeaf { tag: Hex; count: number; listRoot: Hex }
export type WireTokenAnswer =
  | { kind: "present"; leafIndex: WireProof; entries: WirePosting[] }
  | { kind: "absent"; left?: { leaf: WireLeaf; proof: WireProof }; right?: { leaf: WireLeaf; proof: WireProof } };
export interface WireQueryAnswer { tokens: WireTokenAnswer[]; records: WireRecordWithProof[] }
export interface WireManifest { records: { collection: string; recordId: string; revision: number; leaf: Hex }[]; indexLeaves: WireLeaf[] }
export interface WireMember {
  address: string;
  role: Role;
  mldsaPublicKey: Hex;
  kemPublicKey: Hex;
  x25519PublicKey?: Hex;
}
export interface WireEnvelope { epoch: number; envelope: Hex }
export interface WireSignedUpdate {
  dbId: string;
  state: WireState;
  mutation: WireMutation;
  members?: WireMember[];
  envelopes?: WireEnvelope[];
  signer: { address: string; publicKey: Hex };
  signature: Hex;
}

const h = toHex;
const b = (hex: string): Uint8Array => fromHex(hex);

export const wire = {
  state: (s: DatabaseState): WireState => ({
    dbId: s.dbId,
    version: s.version,
    epoch: s.epoch,
    recordsRoot: h(s.recordsRoot),
    recordsCount: s.recordsCount,
    indexRoot: h(s.indexRoot),
    indexCount: s.indexCount,
    aclRoot: h(s.aclRoot),
    prevStateRoot: h(s.prevStateRoot),
  }),
  record: (r: EncryptedRecord): WireRecord => ({
    dbId: r.dbId,
    collection: r.collection,
    recordId: r.recordId,
    revision: r.revision,
    epoch: r.epoch,
    nonce: h(r.nonce),
    ciphertext: h(r.ciphertext),
  }),
  posting: (p: PostingEntry): WirePosting => ({ label: h(p.label), value: h(p.value) }),
  indexEntry: (e: IndexEntry): WireIndexEntry => ({ tag: h(e.tag), entries: e.entries.map(wire.posting) }),
  mutation: (m: Mutation): WireMutation => ({
    putRecords: m.putRecords.map(wire.record),
    deleteRecords: m.deleteRecords.map((d) => ({ collection: d.collection, recordId: d.recordId })),
    setPostings: m.setPostings.map(wire.indexEntry),
  }),
  proof: (p: InclusionProof): WireProof => ({ index: p.index, size: p.size, path: p.path.map(h) }),
  leaf: (l: IndexLeafData): WireLeaf => ({ tag: h(l.tag), count: l.count, listRoot: h(l.listRoot) }),
  recordWithProof: (r: RecordWithProof): WireRecordWithProof => ({ record: wire.record(r.record), proof: wire.proof(r.proof) }),
  tokenAnswer: (t: TokenAnswer): WireTokenAnswer =>
    t.kind === "present"
      ? { kind: "present", leafIndex: wire.proof(t.leafIndex), entries: t.entries.map(wire.posting) }
      : {
          kind: "absent",
          ...(t.left ? { left: { leaf: wire.leaf(t.left.leaf), proof: wire.proof(t.left.proof) } } : {}),
          ...(t.right ? { right: { leaf: wire.leaf(t.right.leaf), proof: wire.proof(t.right.proof) } } : {}),
        },
  queryAnswer: (a: QueryAnswer): WireQueryAnswer => ({
    tokens: a.tokens.map(wire.tokenAnswer),
    records: a.records.map(wire.recordWithProof),
  }),
  manifest: (m: Manifest): WireManifest => ({
    records: m.records.map((r) => ({ collection: r.collection, recordId: r.recordId, revision: r.revision, leaf: h(r.leaf) })),
    indexLeaves: m.indexLeaves.map(wire.leaf),
  }),
  member: (m: Member): WireMember => ({
    address: m.address,
    role: m.role,
    mldsaPublicKey: h(m.mldsaPublicKey),
    kemPublicKey: h(m.kemPublicKey),
    ...(m.x25519PublicKey ? { x25519PublicKey: h(m.x25519PublicKey) } : {}),
  }),
  envelope: (e: KeyEnvelope): WireEnvelope => ({ epoch: e.epoch, envelope: h(e.envelope) }),
  update: (u: SignedUpdate): WireSignedUpdate => ({
    dbId: u.dbId,
    state: wire.state(u.state),
    mutation: wire.mutation(u.mutation),
    ...(u.members ? { members: u.members.map(wire.member) } : {}),
    ...(u.envelopes ? { envelopes: u.envelopes.map(wire.envelope) } : {}),
    signer: { address: u.signer.address, publicKey: h(u.signer.publicKey) },
    signature: h(u.signature),
  }),
};

const int = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new TypeError(`${name} must be a non-negative integer`);
  return value;
};
const str = (value: unknown, name: string): string => {
  if (typeof value !== "string") throw new TypeError(`${name} must be a string`);
  return value;
};
const ROLES = new Set(["owner", "writer", "reader"]);

export const unwire = {
  state: (s: WireState): DatabaseState => ({
    dbId: str(s.dbId, "dbId"),
    version: int(s.version, "version"),
    epoch: int(s.epoch, "epoch"),
    recordsRoot: b(s.recordsRoot),
    recordsCount: int(s.recordsCount, "recordsCount"),
    indexRoot: b(s.indexRoot),
    indexCount: int(s.indexCount, "indexCount"),
    aclRoot: b(s.aclRoot),
    prevStateRoot: b(s.prevStateRoot),
  }),
  record: (r: WireRecord): EncryptedRecord => ({
    dbId: str(r.dbId, "dbId"),
    collection: str(r.collection, "collection"),
    recordId: str(r.recordId, "recordId"),
    revision: int(r.revision, "revision"),
    epoch: int(r.epoch, "epoch"),
    nonce: b(r.nonce),
    ciphertext: b(r.ciphertext),
  }),
  posting: (p: WirePosting): PostingEntry => ({ label: b(p.label), value: b(p.value) }),
  indexEntry: (e: WireIndexEntry): IndexEntry => ({ tag: b(e.tag), entries: e.entries.map(unwire.posting) }),
  mutation: (m: WireMutation): Mutation => ({
    putRecords: (m.putRecords ?? []).map(unwire.record),
    deleteRecords: (m.deleteRecords ?? []).map((d) => ({ collection: str(d.collection, "collection"), recordId: str(d.recordId, "recordId") })),
    setPostings: (m.setPostings ?? []).map(unwire.indexEntry),
  }),
  proof: (p: WireProof): InclusionProof => ({ index: int(p.index, "index"), size: int(p.size, "size"), path: p.path.map(b) }),
  leaf: (l: WireLeaf): IndexLeafData => ({ tag: b(l.tag), count: int(l.count, "count"), listRoot: b(l.listRoot) }),
  recordWithProof: (r: WireRecordWithProof): RecordWithProof => ({ record: unwire.record(r.record), proof: unwire.proof(r.proof) }),
  tokenAnswer: (t: WireTokenAnswer): TokenAnswer =>
    t.kind === "present"
      ? { kind: "present", leafIndex: unwire.proof(t.leafIndex), entries: t.entries.map(unwire.posting) }
      : {
          kind: "absent",
          ...(t.left ? { left: { leaf: unwire.leaf(t.left.leaf), proof: unwire.proof(t.left.proof) } } : {}),
          ...(t.right ? { right: { leaf: unwire.leaf(t.right.leaf), proof: unwire.proof(t.right.proof) } } : {}),
        },
  queryAnswer: (a: WireQueryAnswer): QueryAnswer => ({
    tokens: a.tokens.map(unwire.tokenAnswer),
    records: a.records.map(unwire.recordWithProof),
  }),
  manifest: (m: WireManifest): Manifest => ({
    records: m.records.map((r) => ({
      collection: str(r.collection, "collection"),
      recordId: str(r.recordId, "recordId"),
      revision: int(r.revision, "revision"),
      leaf: b(r.leaf),
    })),
    indexLeaves: m.indexLeaves.map(unwire.leaf),
  }),
  member: (m: WireMember): Member => {
    if (!ROLES.has(m.role)) throw new TypeError("invalid member role");
    return {
      address: str(m.address, "address"),
      role: m.role,
      mldsaPublicKey: b(m.mldsaPublicKey),
      kemPublicKey: b(m.kemPublicKey),
      ...(m.x25519PublicKey ? { x25519PublicKey: b(m.x25519PublicKey) } : {}),
    };
  },
  envelope: (e: WireEnvelope): KeyEnvelope => ({ epoch: int(e.epoch, "epoch"), envelope: b(e.envelope) }),
  update: (u: WireSignedUpdate): SignedUpdate => ({
    dbId: str(u.dbId, "dbId"),
    state: unwire.state(u.state),
    mutation: unwire.mutation(u.mutation),
    ...(u.members ? { members: u.members.map(unwire.member) } : {}),
    ...(u.envelopes ? { envelopes: u.envelopes.map(unwire.envelope) } : {}),
    signer: { address: str(u.signer?.address, "signer.address"), publicKey: b(u.signer.publicKey) },
    signature: b(u.signature),
  }),
};
