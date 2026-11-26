import { expect, test } from "vite-plus/test";
import type { PublicClient } from "viem";
import { dianaApi, readPublications, type PublicationSnapshot } from "@sieve/sdk";
import deployment from "../deployments/diana.json";
import fixture from "../app/public/snapshot.json";

const registry = deployment.registry as `0x${string}`;
const timestamp = 1_795_654_504;

test("publications retain the block timestamp in Unix seconds", async () => {
  const rpc = {
    getLogs: async () => [
      {
        blockNumber: 100n,
        args: { dbKey: "0x01", version: 1n, payload: "0x02" },
        transactionHash: "0x03",
      },
    ],
    getBlock: async () => ({ timestamp: BigInt(timestamp) }),
  } as unknown as PublicClient;
  const updates = await readPublications(rpc, registry, 100n, 100n);
  expect(updates.map((update) => update.timestamp)).toEqual([timestamp]);
});

test("seconds checkpoints and legacy millisecond checkpoints agree on commit time", async () => {
  const snapshot = fixture as PublicationSnapshot;
  const legacy: PublicationSnapshot = {
    ...snapshot,
    timestampUnit: undefined,
    updates: snapshot.updates.map((entry) => ({ ...entry, timestamp: entry.timestamp * 1000 })),
  };
  const rpc = {
    getBlockNumber: async () => BigInt(snapshot.throughBlock),
  } as unknown as PublicClient;
  for (const seed of [snapshot, legacy]) {
    const api = dianaApi(rpc, { ...deployment, registry }, undefined, seed);
    expect((await api.database("estuary-survey")).updatedAt).toBe(timestamp);
    expect((await api.versions("estuary-survey"))[0]?.committedAt).toBe(timestamp);
  }
});
