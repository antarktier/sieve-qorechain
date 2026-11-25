import { sha256 } from "@noble/hashes/sha2.js";
import { open, parseEnvelope, seal, type SealKeyPair } from "@qorechain/qoreseal";
import { compareBytes, concat, fromHex, lp, u32, utf8 } from "./bytes.ts";
import { NATIVE_CHAIN_ID } from "./commit.ts";
import { KEY_LENGTH, PROTOCOL, type EpochKey } from "./keys.ts";
import { merkleRoot } from "./merkle.ts";

export type Role = "owner" | "writer" | "reader";
const ROLE_CODE: Record<Role, number> = { owner: 1, writer: 2, reader: 3 };

export interface Member {
  /** EVM form of the member's QoreChain account (0x, lowercase). */
  address: string;
  role: Role;
  /** ML-DSA-87 identity key (2,592 bytes): authenticates the member's updates. */
  mldsaPublicKey: Uint8Array;
  /** ML-KEM-1024 encapsulation key (1,568 bytes) used to deliver epoch keys. */
  kemPublicKey: Uint8Array;
  /** Optional X25519 key from a signed QoreSeal recipient card (enables hybrid mode). */
  x25519PublicKey?: Uint8Array;
}

/** QoreSeal envelope carrying one epoch's root key to every member of that epoch. */
export interface KeyEnvelope {
  epoch: number;
  envelope: Uint8Array;
}

export function normalizeAddress(address: string): string {
  const bytes = fromHex(address);
  if (bytes.length !== 20) throw new Error(`invalid EVM address ${address}`);
  return `0x${address.replace(/^0x/, "").toLowerCase()}`;
}

export function memberLeaf(member: Member): Uint8Array {
  return concat(
    utf8(`${PROTOCOL}/member`),
    lp(normalizeAddress(member.address)),
    Uint8Array.of(ROLE_CODE[member.role]),
    sha256(member.mldsaPublicKey),
    sha256(member.kemPublicKey),
    sha256(member.x25519PublicKey ?? new Uint8Array(0)),
  );
}

export const envelopeLeaf = (envelope: KeyEnvelope): Uint8Array =>
  concat(utf8(`${PROTOCOL}/envelope`), u32(envelope.epoch), sha256(envelope.envelope));

/** ACL root commits the member list and every epoch key envelope ever issued. */
export function aclRoot(members: Member[], envelopes: KeyEnvelope[]): Uint8Array {
  const memberLeaves = members.map(memberLeaf).sort(compareBytes);
  const envelopeLeaves = [...envelopes].sort((a, b) => a.epoch - b.epoch).map(envelopeLeaf);
  return merkleRoot([...memberLeaves, ...envelopeLeaves]);
}

export const epochPurpose = (dbId: string, epoch: number): string => `${PROTOCOL}/epoch|${dbId}|${epoch}`;

/**
 * Seals an epoch root key to members with QoreSeal (ML-KEM-1024, plus X25519 when
 * every member supplied a card key). Removed members are simply not recipients,
 * so they cannot open keys for this or later epochs.
 */
export function sealEpochKey(key: EpochKey, members: Member[]): KeyEnvelope {
  if (members.length === 0) throw new Error("an epoch needs at least one member");
  const hybrid = members.every((m) => m.x25519PublicKey);
  const envelope = seal({
    chainId: NATIVE_CHAIN_ID,
    purpose: epochPurpose(key.dbId, key.epoch),
    recipients: members.map((m) =>
      hybrid
        ? { mlkemPublicKey: m.kemPublicKey, x25519PublicKey: m.x25519PublicKey }
        : { mlkemPublicKey: m.kemPublicKey },
    ),
    plaintext: key.rootKey,
    aad: utf8(key.dbId),
    mode: hybrid ? "hybrid" : "mlkem",
  });
  return { epoch: key.epoch, envelope };
}

export function openEpochKey(dbId: string, envelope: KeyEnvelope, keys: SealKeyPair): EpochKey {
  const rootKey = open({
    chainId: NATIVE_CHAIN_ID,
    purpose: epochPurpose(dbId, envelope.epoch),
    envelope: envelope.envelope,
    keys,
    aad: utf8(dbId),
  });
  if (rootKey.length !== KEY_LENGTH) throw new Error("epoch key has wrong length");
  return { dbId, epoch: envelope.epoch, rootKey };
}

/** Number of recipients in an envelope (public: QoreSeal does not hide it). */
export const envelopeRecipients = (envelope: KeyEnvelope): number => parseEnvelope(envelope.envelope).entries.length;

