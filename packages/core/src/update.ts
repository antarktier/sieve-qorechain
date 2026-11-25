import { equalBytes, toHex } from "./bytes.ts";
import { aclRoot, normalizeAddress, type KeyEnvelope, type Member } from "./acl.ts";
import { applyMutationToManifest, rootsOfManifest, type Manifest, type Mutation } from "./authdb.ts";
import { commitMessage, keccak256, verifyPq } from "./commit.ts";
import { GENESIS_PREV_ROOT, stateRoot, type DatabaseState } from "./state.ts";

export interface Signer {
  address: string;
  publicKey: Uint8Array;
}

export interface SignedUpdate {
  dbId: string;
  state: DatabaseState;
  mutation: Mutation;
  /** Full member list after this update; omit when unchanged. */
  members?: Member[];
  /** Newly issued epoch key envelopes. */
  envelopes?: KeyEnvelope[];
  signer: Signer;
  /** ML-DSA-87 signature over QoreSign message bytes of `commitMessage`. */
  signature: Uint8Array;
}

/** Everything a verifier needs to know about the head of a database. */
export interface DatabaseHead {
  state: DatabaseState;
  manifest: Manifest;
  members: Member[];
  envelopes: KeyEnvelope[];
}

export class UpdateRejected extends Error {
  override name = "UpdateRejected";
}

const fail = (message: string): never => {
  throw new UpdateRejected(message);
};

/**
 * Validates a signed state transition and returns the new head. The untrusted
 * server runs this before storing an update; any client can replay the whole
 * history with it to audit a database from genesis.
 */
export function applySignedUpdate(prev: DatabaseHead | null, update: SignedUpdate, registry: string): DatabaseHead {
  const { state } = update;
  if (state.dbId !== update.dbId) fail("state belongs to another database");
  const expectedVersion = prev ? prev.state.version + 1 : 1;
  if (state.version !== expectedVersion) fail(`expected version ${expectedVersion}, got ${state.version}`);
  const prevRoot = prev ? stateRoot(prev.state) : GENESIS_PREV_ROOT;
  if (!equalBytes(state.prevStateRoot, prevRoot)) fail("prevStateRoot does not link to the current head");
  const prevEpoch = prev?.state.epoch ?? -1;
  if (state.epoch < Math.max(prevEpoch, 0)) fail("epoch cannot go backwards");

  const members = update.members ?? prev?.members ?? fail("genesis must declare members");
  const seenAddresses = new Set<string>();
  for (const member of members) {
    const address = normalizeAddress(member.address);
    if (seenAddresses.has(address)) fail(`duplicate member ${address}`);
    seenAddresses.add(address);
    if (member.mldsaPublicKey.length !== 2592) fail(`member ${address} ML-DSA-87 key must be 2592 bytes`);
    if (member.kemPublicKey.length !== 1568) fail(`member ${address} ML-KEM-1024 key must be 1568 bytes`);
  }
  if (!members.some((m) => m.role === "owner")) fail("a database needs an owner");

  const authority = prev?.members ?? members;
  const signerAddress = normalizeAddress(update.signer.address);
  const signerMember = authority.find((m) => normalizeAddress(m.address) === signerAddress);
  if (!signerMember || signerMember.role === "reader") fail("signer is not an authorised writer");
  if (!equalBytes(keccak256(signerMember!.mldsaPublicKey), keccak256(update.signer.publicKey))) {
    fail("signer key differs from the member's registered ML-DSA-87 key");
  }
  if (prev && update.members && signerMember!.role !== "owner") fail("only the owner can change members");

  const envelopes = [...(prev?.envelopes ?? [])];
  for (const envelope of update.envelopes ?? []) {
    if (envelope.epoch > state.epoch) fail("envelope is for a future epoch");
    if (envelope.epoch < state.epoch && !update.members) fail("re-sealing past epochs is only allowed when members change");
    envelopes.push(envelope);
  }
  if (state.epoch !== prevEpoch && !(update.envelopes ?? []).some((e) => e.epoch === state.epoch)) {
    fail(`epoch ${state.epoch} needs a key envelope`);
  }
  if (prev && update.members && state.epoch === prevEpoch) {
    const removed = prev.members.some(
      (old) => !members.some((m) => normalizeAddress(m.address) === normalizeAddress(old.address)),
    );
    if (removed) fail("removing a member requires rotating to a new epoch");
    const added = members.filter(
      (m) => !prev.members.some((old) => normalizeAddress(old.address) === normalizeAddress(m.address)),
    );
    if (added.length > 0 && !(update.envelopes ?? []).length) fail("adding a member requires re-sealing the epoch key");
  }

  for (const record of update.mutation.putRecords) {
    if (record.dbId !== update.dbId) fail("record belongs to another database");
    if (record.epoch !== state.epoch) fail(`new records must use epoch ${state.epoch}`);
  }

  const manifest = applyMutationSafe(prev?.manifest, update.mutation);
  const roots = rootsOfManifest(manifest);
  if (!equalBytes(roots.recordsRoot, state.recordsRoot) || roots.recordsCount !== state.recordsCount) {
    fail("records root does not match the mutation");
  }
  if (!equalBytes(roots.indexRoot, state.indexRoot) || roots.indexCount !== state.indexCount) {
    fail("index root does not match the mutation");
  }
  if (!equalBytes(aclRoot(members, envelopes), state.aclRoot)) fail("ACL root does not match members and envelopes");

  const message = commitMessage(
    { dbId: update.dbId, version: state.version, stateRoot: stateRoot(state), prevStateRoot: prevRoot },
    registry,
  );
  if (!verifyPq(update.signer.publicKey, message, update.signature)) fail("ML-DSA-87 signature is invalid");
  return { state, manifest, members, envelopes };
}

function applyMutationSafe(manifest: Manifest | undefined, mutation: Mutation): Manifest {
  try {
    return applyMutationToManifest(manifest ?? { records: [], indexLeaves: [] }, mutation);
  } catch (error) {
    throw new UpdateRejected(error instanceof Error ? error.message : String(error));
  }
}

export const stateRootHex = (state: DatabaseState): string => toHex(stateRoot(state));
