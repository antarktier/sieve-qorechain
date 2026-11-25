import { keccak_256 } from "@noble/hashes/sha3.js";
import { messagePqSignBytes, pqSign, pqVerify } from "@qorechain/qoresign";
import { concat, fromHex, toHex, utf8 } from "./bytes.ts";

/**
 * Commit and authorization messages. Encoded exactly like Solidity `abi.encode`
 * of static types so the SieveRegistry contract can rebuild the bytes and check
 * the ML-DSA-87 signature with the QoreChain pqcVerify precompile (0x...0a01).
 */
export const NATIVE_CHAIN_ID = "qorechain-diana";
export const EVM_CHAIN_ID = 9800n;

const word = (bytes: Uint8Array, left = true): Uint8Array => {
  if (bytes.length > 32) throw new Error("ABI word overflow");
  const out = new Uint8Array(32);
  out.set(bytes, left ? 32 - bytes.length : 0);
  return out;
};
export const tag32 = (text: string): Uint8Array => word(utf8(text), false);
export const uintWord = (value: bigint | number): Uint8Array => {
  let v = BigInt(value);
  if (v < 0n) throw new RangeError("uint must be non-negative");
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0 && v > 0n; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v > 0n) throw new RangeError("uint256 overflow");
  return out;
};
export const bytes32Word = (hexOrBytes: string | Uint8Array): Uint8Array => {
  const bytes = typeof hexOrBytes === "string" ? fromHex(hexOrBytes) : hexOrBytes;
  if (bytes.length !== 32) throw new Error("expected 32 bytes");
  return bytes;
};
export const addressWord = (address: string): Uint8Array => {
  const bytes = fromHex(address);
  if (bytes.length !== 20) throw new Error("expected 20-byte address");
  return word(bytes);
};
export const boolWord = (value: boolean): Uint8Array => uintWord(value ? 1 : 0);

export const keccak256 = (bytes: Uint8Array): Uint8Array => keccak_256(bytes);

export function isDbId(dbId: string): boolean {
  return /^[0-9a-f]{64}$/.test(dbId);
}

export interface CommitFields {
  dbId: string;
  version: number;
  stateRoot: Uint8Array;
  prevStateRoot: Uint8Array;
}

export function commitMessage(fields: CommitFields, registry: string, chainId = EVM_CHAIN_ID): Uint8Array {
  return concat(
    tag32("SIEVE_COMMIT_V1"),
    bytes32Word(fields.dbId),
    uintWord(fields.version),
    bytes32Word(fields.stateRoot),
    bytes32Word(fields.prevStateRoot),
    addressWord(registry),
    uintWord(chainId),
  );
}

export function writerMessage(
  args: { dbId: string; writer: string; allowed: boolean; nonce: number },
  registry: string,
  chainId = EVM_CHAIN_ID,
): Uint8Array {
  return concat(
    tag32("SIEVE_WRITER_V1"),
    bytes32Word(args.dbId),
    addressWord(args.writer),
    boolWord(args.allowed),
    uintWord(args.nonce),
    addressWord(registry),
    uintWord(chainId),
  );
}

/** Proof of possession binding an EVM address to an ML-DSA-87 public key. */
export function keyBindingMessage(account: string, mldsaPublicKey: Uint8Array, registry: string, chainId = EVM_CHAIN_ID): Uint8Array {
  return concat(
    tag32("SIEVE_KEY_V1"),
    addressWord(account),
    keccak256(mldsaPublicKey),
    addressWord(registry),
    uintWord(chainId),
  );
}

/** Bytes the ML-DSA-87 key actually signs (QoreSign off-chain message domain). */
export const pqSignBytes = (data: Uint8Array): Uint8Array => messagePqSignBytes(NATIVE_CHAIN_ID, data);

export function signPq(secretKey: Uint8Array, data: Uint8Array): Uint8Array {
  return pqSign(secretKey, pqSignBytes(data));
}

export function verifyPq(publicKey: Uint8Array, data: Uint8Array, signature: Uint8Array): boolean {
  try {
    return pqVerify(publicKey, pqSignBytes(data), signature);
  } catch {
    return false;
  }
}

export const hex0x = (bytes: Uint8Array): `0x${string}` => `0x${toHex(bytes)}`;
