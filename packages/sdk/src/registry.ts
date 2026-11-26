/**
 * Where the client learns the latest committed state, independently of the
 * storage service. On Diana this is the commitment registry contract read
 * straight from the EVM RPC; a service that serves an older or different
 * state than the chain is caught here.
 */
import { createPublicClient, http, keccak256, toBytes, type Abi, type PublicClient } from "viem";
import { fromHex, NO_REGISTRY } from "@sieve/core";
import type { SieveApi, ServiceConfig } from "./api.ts";

export interface Committed {
  version: number;
  stateRoot: Uint8Array;
}

export interface CommitmentSource {
  kind: "chain" | "service";
  /** Human description for the UI, e.g. "Registry 0x12…ab on chain 9800". */
  describe: string;
  /** Registry address that update signatures are bound to (zero address without a chain). */
  registry: string;
  head(dbId: string): Promise<Committed | null>;
  rootAt?(dbId: string, version: number): Promise<Uint8Array>;
}

/** Registry ABI the frontend expects; kept in sync with contracts/ by the backend worker. */
export const registryAbi = [
  {
    type: "function",
    name: "head",
    stateMutability: "view",
    inputs: [{ name: "dbKey", type: "bytes32" }],
    outputs: [
      { name: "version", type: "uint64" },
      { name: "stateRoot", type: "bytes32" },
    ],
  },
  {
    type: "function",
    name: "rootAt",
    stateMutability: "view",
    inputs: [
      { name: "dbKey", type: "bytes32" },
      { name: "version", type: "uint64" },
    ],
    outputs: [{ name: "root", type: "bytes32" }],
  },
] as const satisfies Abi;

export const dbKeyOf = (dbId: string): `0x${string}` => keccak256(toBytes(dbId));

export function chainRegistry(config: ServiceConfig, rpc?: PublicClient): CommitmentSource {
  if (!config.registry) throw new Error("No registry configured.");
  const registry = config.registry;
  const client = rpc ?? createPublicClient({ transport: http(config.evmRpc) });
  return {
    kind: "chain",
    describe: `Registry ${registry} on EVM chain ${config.evmChainId}`,
    registry,
    async rootAt(dbId, version) {
      return fromHex(
        await client.readContract({
          address: registry,
          abi: registryAbi,
          functionName: "rootAt",
          args: [dbKeyOf(dbId), BigInt(version)],
        }),
      );
    },
    async head(dbId) {
      const [version, root] = await client.readContract({
        address: registry,
        abi: registryAbi,
        functionName: "head",
        args: [dbKeyOf(dbId)],
      });
      if (version === 0n) return null;
      return { version: Number(version), stateRoot: fromHex(root) };
    },
  };
}

/** Local devnet only: the service reports its own head. Clearly weaker; the UI says so. */
export function serviceRegistry(api: SieveApi): CommitmentSource {
  return {
    kind: "service",
    describe: "Service-reported head (local devnet, no chain)",
    registry: NO_REGISTRY,
    head: (dbId) => api.commitment(dbId),
  };
}

export const commitmentSourceFor = (config: ServiceConfig, api: SieveApi): CommitmentSource =>
  config.registry ? chainRegistry(config) : serviceRegistry(api);
