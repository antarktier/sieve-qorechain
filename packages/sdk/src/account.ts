import { shake256 } from "@noble/hashes/sha3.js";
import { utf8 } from "@sieve/core";
import {
  CANONICAL_DERIVATION_DOMAIN,
  addressFromBytes,
  deriveCanonicalPqKey,
  deriveClassicalKey,
} from "@qorechain/qoresign";
import { bytesToHex, hexToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveIdentity } from "./identity.ts";

export function dianaAccount(label: string, phrase: string) {
  const mnemonic = phrase.trim().replace(/\s+/g, " ").normalize("NFKD");
  const classical = deriveClassicalKey({ mnemonic, type: "eth_secp256k1" });
  const privateKey = bytesToHex(classical.privateKey);
  const account = privateKeyToAccount(privateKey);
  const { bech32 } = addressFromBytes(hexToBytes(account.address));
  const pqc = deriveCanonicalPqKey({ mnemonic, address: bech32 });
  const signSeed = shake256(utf8(`${CANONICAL_DERIVATION_DOMAIN}|${bech32}|${mnemonic}`), {
    dkLen: 32,
  });
  const sealSeed = shake256(utf8(`sieve/v1/qoreseal|${bech32}|${mnemonic}`), { dkLen: 32 });
  const identity = deriveIdentity({ label, signSeed, sealSeed });
  if (bytesToHex(identity.signPublicKey) !== bytesToHex(pqc.publicKey))
    throw new Error("Diana PQ key derivation mismatch");
  return { role: label, account, bech32, classical, privateKey, pqc, identity };
}
