/**
 * Access-control list committed in the state root (aclRoot). Each member's
 * keys are bound to their ML-DSA-87 identity; revocation records the version
 * at which the member lost access to future epochs.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { concat, lp, merkleRoot, PROTOCOL, u64, utf8 } from "@sieve/core";
import { memberIdOf, verifyRecipientCard, type RecipientCard } from "./identity.ts";

export type Role = "owner" | "writer" | "reader";

export interface Member extends RecipientCard {
  memberId: string;
  role: Role;
  addedVersion: number;
  /** Version at which access to new epochs ended, or null while active. */
  revokedVersion: number | null;
}

export const canWrite = (m: Member): boolean => m.revokedVersion === null && m.role !== "reader";
export const canAdmin = (m: Member): boolean => m.revokedVersion === null && m.role === "owner";

export function aclLeaf(m: Member): Uint8Array {
  return concat(
    utf8(`${PROTOCOL}/acl-leaf`),
    lp(m.memberId),
    lp(m.role),
    lp(m.label),
    sha256(m.signPublicKey),
    sha256(m.mlkemPublicKey),
    sha256(m.x25519PublicKey),
    u64(m.addedVersion),
    u64(m.revokedVersion ?? 0),
  );
}

export const sortMembers = (members: Member[]): Member[] =>
  [...members].sort((a, b) => (a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0));

export const aclRoot = (members: Member[]): Uint8Array =>
  merkleRoot(sortMembers(members).map(aclLeaf));

/** Checks every member's binding signature and id. Throws on the first bad binding. */
export function verifyMembers(members: Member[]): void {
  const seen = new Set<string>();
  for (const m of members) {
    if (seen.has(m.memberId)) throw new Error(`member ${m.memberId} listed twice`);
    seen.add(m.memberId);
    if (memberIdOf(m.signPublicKey) !== m.memberId)
      throw new Error(`member ${m.label} id does not match its key`);
    if (!verifyRecipientCard(m)) throw new Error(`member ${m.label} key binding is invalid`);
  }
}

export const memberFromCard = (card: RecipientCard, role: Role, addedVersion: number): Member => ({
  ...card,
  memberId: memberIdOf(card.signPublicKey),
  role,
  addedVersion,
  revokedVersion: null,
});
