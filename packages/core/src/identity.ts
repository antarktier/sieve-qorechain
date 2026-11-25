import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  addressFromPublicKey,
  deriveCanonicalPqKey,
  deriveClassicalKey,
  type ClassicalKey,
  type PqKeyPair,
} from "@qorechain/qoresign";
import { deriveSealKeys, type SealKeyPair } from "@qorechain/qoreseal";
import type { Member, Role } from "./acl.ts";

/**
 * A QoreChain identity derived from one BIP-39 mnemonic: the eth_secp256k1
 * account key (QoreChain's EVM-compatible account), the canonical ML-DSA-87 key
 * QoreChain registers with MsgRegisterPQCKeyV2, and QoreSeal ML-KEM-1024/X25519 keys.
 */
export interface Identity {
  mnemonic: string;
  /** 0x form of the account. */
  address: string;
  bech32: string;
  classical: ClassicalKey;
  pq: PqKeyPair;
  seal: SealKeyPair;
}

export function newMnemonic(): string {
  return generateMnemonic(wordlist, 256);
}

export function identityFromMnemonic(mnemonic: string): Identity {
  const words = mnemonic.trim().split(/\s+/).join(" ");
  if (!validateMnemonic(words, wordlist)) throw new Error("invalid BIP-39 mnemonic");
  const classical = deriveClassicalKey({ mnemonic: words, type: "eth_secp256k1" });
  const account = addressFromPublicKey(classical.publicKey, "eth_secp256k1");
  return {
    mnemonic: words,
    address: `0x${account.hex.replace(/^0x/, "").toLowerCase()}`,
    bech32: account.bech32,
    classical,
    pq: deriveCanonicalPqKey({ mnemonic: words, address: account.bech32 }),
    seal: deriveSealKeys({ mnemonic: words }),
  };
}

export const generateIdentity = (): Identity => identityFromMnemonic(newMnemonic());

export function memberOf(identity: Identity, role: Role): Member {
  return {
    address: identity.address,
    role,
    mldsaPublicKey: identity.pq.publicKey,
    kemPublicKey: identity.seal.mlkemPublicKey,
    x25519PublicKey: identity.seal.x25519PublicKey,
  };
}
