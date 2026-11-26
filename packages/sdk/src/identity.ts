/**
 * Local post-quantum identity. Two 32-byte seeds stay in this browser:
 * one derives the ML-DSA-87 signing key, the other the QoreSeal
 * (ML-KEM-1024 + X25519) decryption key. Nothing secret is ever sent.
 */
import { mldsa87, pubkeyHash } from "@qorechain/pqc";
import { sealKeysFromSeed, type SealKeyPair } from "@qorechain/qoreseal";
import { concat, fromHex, lp, toHex, utf8 } from "@sieve/core";

export const CHAIN_ID = "qorechain-diana";
export const MSG_PREFIX = `qorechain-msg-v1|${CHAIN_ID}|`;

export interface IdentitySeeds {
  label: string;
  signSeed: Uint8Array;
  sealSeed: Uint8Array;
}

export interface Identity extends IdentitySeeds {
  memberId: string;
  signPublicKey: Uint8Array;
  signSecretKey: Uint8Array;
  seal: SealKeyPair;
}

export function memberIdOf(signPublicKey: Uint8Array): string {
  return toHex(pubkeyHash(signPublicKey, 20));
}

export function deriveIdentity(seeds: IdentitySeeds): Identity {
  if (seeds.signSeed.length !== 32 || seeds.sealSeed.length !== 32)
    throw new Error("seeds must be 32 bytes");
  const sign = mldsa87.keygen(seeds.signSeed);
  return {
    ...seeds,
    memberId: memberIdOf(sign.publicKey),
    signPublicKey: sign.publicKey,
    signSecretKey: sign.secretKey,
    seal: sealKeysFromSeed(seeds.sealSeed),
  };
}

export function newIdentity(label: string): Identity {
  return deriveIdentity({
    label,
    signSeed: crypto.getRandomValues(new Uint8Array(32)),
    sealSeed: crypto.getRandomValues(new Uint8Array(32)),
  });
}

/** Domain-separated off-chain message, using QoreChain's off-chain prefix. */
export const sieveMessage = (purpose: string, ...parts: Uint8Array[]): Uint8Array =>
  concat(utf8(`${MSG_PREFIX}sieve/v1/${purpose}|`), ...parts.map((p) => lp(p)));

export function sign(identity: Identity, message: Uint8Array): Uint8Array {
  return mldsa87.sign(identity.signSecretKey, message, { hedged: true });
}

export const verify = (
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean => mldsa87.verify(publicKey, message, signature);

// ------------------------------------------------------- recipient binding

/** A public recipient card: ML-KEM/X25519 keys bound to an ML-DSA-87 identity by signature. */
export interface RecipientCard {
  label: string;
  signPublicKey: Uint8Array;
  mlkemPublicKey: Uint8Array;
  x25519PublicKey: Uint8Array;
  binding: Uint8Array;
}

export const bindingMessage = (c: Omit<RecipientCard, "binding">): Uint8Array =>
  sieveMessage("recipient", utf8(c.label), c.signPublicKey, c.mlkemPublicKey, c.x25519PublicKey);

export function recipientCardOf(identity: Identity): RecipientCard {
  const card = {
    label: identity.label,
    signPublicKey: identity.signPublicKey,
    mlkemPublicKey: identity.seal.mlkemPublicKey,
    x25519PublicKey: identity.seal.x25519PublicKey,
  };
  return { ...card, binding: sign(identity, bindingMessage(card)) };
}

export const verifyRecipientCard = (card: RecipientCard): boolean =>
  card.signPublicKey.length === 2592 &&
  card.mlkemPublicKey.length === 1568 &&
  card.x25519PublicKey.length === 32 &&
  verify(card.signPublicKey, bindingMessage(card), card.binding);

const CARD_PREFIX = "sieve-recipient-v1:";

export function cardToText(card: RecipientCard): string {
  return (
    CARD_PREFIX +
    JSON.stringify({
      label: card.label,
      signPublicKey: toHex(card.signPublicKey),
      mlkemPublicKey: toHex(card.mlkemPublicKey),
      x25519PublicKey: toHex(card.x25519PublicKey),
      binding: toHex(card.binding),
    })
  );
}

export function cardFromText(text: string): RecipientCard {
  const trimmed = text.trim();
  if (!trimmed.startsWith(CARD_PREFIX))
    throw new Error(`Recipient cards start with "${CARD_PREFIX}".`);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(trimmed.slice(CARD_PREFIX.length)) as Record<string, unknown>;
  } catch {
    throw new Error("The recipient card is not valid JSON.");
  }
  const field = (name: string): string => {
    const v = raw[name];
    if (typeof v !== "string") throw new Error(`The recipient card is missing ${name}.`);
    return v;
  };
  const card: RecipientCard = {
    label: field("label"),
    signPublicKey: fromHex(field("signPublicKey")),
    mlkemPublicKey: fromHex(field("mlkemPublicKey")),
    x25519PublicKey: fromHex(field("x25519PublicKey")),
    binding: fromHex(field("binding")),
  };
  if (!verifyRecipientCard(card)) {
    throw new Error("The recipient card signature does not match its keys.");
  }
  return card;
}

// ---------------------------------------------------------------- storage

const STORAGE_KEY = "sieve-identity-v1";

export interface IdentityStore {
  load(): Identity | null;
  save(identity: Identity): void;
  clear(): void;
}

export function exportSeeds(identity: IdentitySeeds): string {
  return JSON.stringify({
    label: identity.label,
    signSeed: toHex(identity.signSeed),
    sealSeed: toHex(identity.sealSeed),
  });
}

export function importSeeds(text: string): Identity {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("The recovery file is not valid JSON.");
  }
  if (
    typeof raw.label !== "string" ||
    typeof raw.signSeed !== "string" ||
    typeof raw.sealSeed !== "string"
  ) {
    throw new Error("The recovery file must contain label, signSeed and sealSeed.");
  }
  return deriveIdentity({
    label: raw.label,
    signSeed: fromHex(raw.signSeed),
    sealSeed: fromHex(raw.sealSeed),
  });
}

export const localIdentityStore = (storage: Storage = localStorage): IdentityStore => ({
  load() {
    const text = storage.getItem(STORAGE_KEY);
    if (!text) return null;
    try {
      return importSeeds(text);
    } catch {
      return null;
    }
  },
  save(identity) {
    storage.setItem(STORAGE_KEY, exportSeeds(identity));
  },
  clear() {
    storage.removeItem(STORAGE_KEY);
  },
});
