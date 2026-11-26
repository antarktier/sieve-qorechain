/**
 * Update validation run by the (untrusted) storage service before it stores or
 * anchors anything. Clients never rely on it: they verify answers themselves.
 * It keeps garbage out of the database and the on-chain registry.
 */
import {
  applyMutationToManifest,
  equalBytes,
  GENESIS_PREV_ROOT,
  NO_REGISTRY,
  rootsOfManifest,
  stateRoot,
  type DatabaseState,
  type Manifest,
  type Mutation,
} from "@sieve/core";
import { aclRoot, canAdmin, canWrite, verifyMembers, type Member } from "./acl.ts";
import { decodeMember, type SignedUpdate } from "./api.ts";
import { updateMessage } from "./client.ts";
import { verify } from "./identity.ts";
import { bytes, decodeMutation, decodeState } from "./wire.ts";

export interface ValidatedHead {
  state: DatabaseState;
  manifest: Manifest;
  members: Member[];
}

export interface ValidatedUpdate extends ValidatedHead {
  mutation: Mutation;
  envelopes: { memberId: string; epoch: number; envelope: Uint8Array }[];
  signer: Uint8Array;
  signature: Uint8Array;
  summary: { puts: number; deletes: number; postings: number; aclChanged: boolean };
}

export class UpdateRejected extends Error {
  override name = "UpdateRejected";
}

const reject = (message: string): never => {
  throw new UpdateRejected(message);
};

export function validateUpdate(
  head: ValidatedHead | null,
  update: SignedUpdate,
  registry: string = NO_REGISTRY,
): ValidatedUpdate {
  let state: DatabaseState;
  let mutation: Mutation;
  let signer: Uint8Array;
  let signature: Uint8Array;
  let members: Member[];
  try {
    state = decodeState(update.state);
    mutation = decodeMutation(update.mutation);
    signer = bytes(update.signer, "signer", 2592);
    signature = bytes(update.signature, "signature");
    members = update.members ? update.members.map((m) => decodeMember(m)) : (head?.members ?? []);
  } catch (error) {
    throw new UpdateRejected(error instanceof Error ? error.message : String(error));
  }
  if (state.dbId !== update.dbId) reject("state.dbId does not match dbId");
  const expected = head ? head.state.version + 1 : 1;
  if (state.version !== expected) reject(`version must be ${expected}`);
  const prev = head ? stateRoot(head.state) : GENESIS_PREV_ROOT;
  if (!equalBytes(state.prevStateRoot, prev))
    reject("prevStateRoot does not link to the current head");
  if (head && state.epoch < head.state.epoch) reject("epoch cannot decrease");
  if (!head && state.epoch !== 0) reject("genesis must use epoch 0");
  if (!verify(signer, updateMessage(state, registry), signature))
    reject("invalid ML-DSA-87 signature");

  if (update.members) {
    try {
      verifyMembers(members);
    } catch (error) {
      reject(error instanceof Error ? error.message : String(error));
    }
  }
  if (members.length === 0 || !members.some(canAdmin)) reject("a database needs an active owner");
  if (!equalBytes(aclRoot(members), state.aclRoot))
    reject("aclRoot does not match the member list");

  const authority = head ? head.members : members;
  const author = authority.find((m) => equalBytes(m.signPublicKey, signer));
  if (!author || !canWrite(author)) reject("signer is not an active writer");
  const aclChanged = !!head && !equalBytes(head.state.aclRoot, state.aclRoot);
  const epochChanged = !!head && state.epoch !== head.state.epoch;
  if ((aclChanged || epochChanged) && !canAdmin(author!))
    reject("only an owner can change access or rotate keys");

  if (head && update.members) {
    for (const old of head.members) {
      const now = members.find((m) => m.memberId === old.memberId);
      if (!now) reject(`member ${old.label} cannot be deleted; mark it revoked`);
      if (old.revokedVersion !== null && now!.revokedVersion !== old.revokedVersion)
        reject("revocations are permanent");
      if (old.revokedVersion === null && now!.revokedVersion !== null) {
        if (now!.revokedVersion !== state.version)
          reject("revokedVersion must equal the revoking version");
        if (!epochChanged) reject("revoking a member must rotate to a new epoch");
      }
    }
    for (const m of members) {
      if (
        !head.members.some((old) => old.memberId === m.memberId) &&
        m.addedVersion !== state.version
      ) {
        reject(`new member ${m.label} must have addedVersion ${state.version}`);
      }
    }
  }

  let envelopes: ValidatedUpdate["envelopes"];
  try {
    envelopes = (update.envelopes ?? []).map((e) => ({
      memberId: e.memberId,
      epoch: e.epoch,
      envelope: bytes(e.envelope, "envelope"),
    }));
  } catch (error) {
    throw new UpdateRejected(error instanceof Error ? error.message : String(error));
  }
  const active = members.filter((m) => m.revokedVersion === null);
  for (const e of envelopes) {
    if (!Number.isSafeInteger(e.epoch) || e.epoch < 0 || e.epoch > state.epoch)
      reject("envelope epoch out of range");
    if (!active.some((m) => m.memberId === e.memberId))
      reject(`envelope for ${e.memberId} who is not an active member`);
  }
  if (!head || epochChanged) {
    for (const m of active) {
      if (!envelopes.some((e) => e.memberId === m.memberId && e.epoch === state.epoch)) {
        reject(`member ${m.label} has no key envelope for epoch ${state.epoch}`);
      }
    }
  }
  if (head) {
    for (const m of active) {
      const isNew = !head.members.some((old) => old.memberId === m.memberId);
      if (isNew && !envelopes.some((e) => e.memberId === m.memberId && e.epoch === state.epoch)) {
        reject(`new member ${m.label} has no key envelope for epoch ${state.epoch}`);
      }
    }
  }

  for (const r of mutation.putRecords) {
    if (r.dbId !== state.dbId) reject("record belongs to another database");
    if (r.epoch !== state.epoch) reject(`records must be encrypted under epoch ${state.epoch}`);
  }
  let manifest: Manifest;
  try {
    manifest = applyMutationToManifest(
      head?.manifest ?? { recordLeaves: [], indexLeaves: [] },
      mutation,
    );
  } catch (error) {
    throw new UpdateRejected(error instanceof Error ? error.message : String(error));
  }
  const roots = rootsOfManifest(manifest);
  if (
    !equalBytes(roots.recordsRoot, state.recordsRoot) ||
    !equalBytes(roots.indexRoot, state.indexRoot) ||
    roots.recordsCount !== state.recordsCount ||
    roots.indexCount !== state.indexCount
  ) {
    reject("signed roots do not match the applied mutation");
  }
  return {
    state,
    manifest,
    members,
    mutation,
    envelopes,
    signer,
    signature,
    summary: {
      puts: mutation.putRecords.length,
      deletes: mutation.deleteRecords.length,
      postings: mutation.setPostings.length,
      aclChanged,
    },
  };
}
