import {
  applyMutation,
  commitMessage,
  concat,
  emptySnapshot,
  equalBytes,
  hex0x,
  manifestOf,
  pqSignBytes,
  inclusionProver,
  recordLeaf,
  sortedRecords,
  stateRoot,
  writerMessage,
  type Snapshot,
} from "@sieve/core";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  hexToBytes,
  keccak256,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import type {
  Commit,
  DatabaseSummary,
  ServiceConfig,
  SignedUpdate,
  SieveApi,
  VersionEntry,
} from "./api.ts";
import { answerQuery } from "@sieve/core";
import { canWrite } from "./acl.ts";
import { sign, verify, type Identity } from "./identity.ts";
import { dbKeyOf, registryAbi } from "./registry.ts";
import { validateUpdate, type ValidatedUpdate } from "./validate.ts";
import { bytes, decodeState, hex } from "./wire.ts";

export const publicationAbi = parseAbi([
  "event Published(bytes32 indexed dbKey, uint64 indexed version, bytes payload)",
  "function publish((bytes32 dbKey, uint64 version, bytes32 stateRoot, bytes32 prevRoot, address signerAccount, bytes pubkey, bytes signature, bytes payload, bytes payloadSignature) p, (bytes32 keyHash, bool allowed, bytes signature)[] grants)",
  "function info(bytes32 dbKey) view returns ((uint64 version, uint64 updatedAt, uint64 writerNonce, bytes32 stateRoot, bytes32 ownerKey))",
  "function isRegisteredTo(address account, bytes pubkey) view returns (bool)",
]);

export interface DianaDeployment {
  registry: Address;
  fromBlock: string;
  evmRpc: string;
}

export interface PublishedUpdate {
  dbKey: Hex;
  version: string;
  payload: Hex;
  block: string;
  /** Unix seconds. */
  timestamp: number;
  txHash: Hex;
  authentication?: { signature: Hex; grantsHash: Hex };
}

export interface PublicationSnapshot {
  registry: Address;
  throughBlock: string;
  timestampUnit?: "seconds";
  updates: PublishedUpdate[];
}

export interface DianaPublisher {
  address: Address;
  identity: Identity;
  send(to: Address, data: Hex): Promise<TransactionReceipt>;
}

export async function readPublications(
  rpc: PublicClient,
  registry: Address,
  from: bigint,
  to: bigint,
  dbKey?: Hex,
): Promise<PublishedUpdate[]> {
  const updates: PublishedUpdate[] = [];
  const timestamps = new Map<bigint, number>();
  for (let cursor = from; cursor <= to;) {
    const end = cursor + 1999n < to ? cursor + 1999n : to;
    const logs = await rpc.getLogs({
      address: registry,
      event: publicationAbi[0],
      args: dbKey ? { dbKey } : {},
      fromBlock: cursor,
      toBlock: end,
      strict: true,
    });
    for (const log of logs) {
      const block = log.blockNumber;
      let timestamp = timestamps.get(block);
      if (timestamp === undefined) {
        timestamp = Number((await rpc.getBlock({ blockNumber: block })).timestamp);
        timestamps.set(block, timestamp);
      }
      updates.push({
        dbKey: log.args.dbKey,
        version: String(log.args.version),
        payload: log.args.payload,
        block: String(block),
        timestamp,
        txHash: log.transactionHash,
      });
    }
    cursor = end + 1n;
  }
  return updates;
}

const hashGrants = (grants: readonly { keyHash: Hex; allowed: boolean; signature: Hex }[]) =>
  keccak256(encodeAbiParameters(publicationAbi[1].inputs.slice(1), [grants]));

export async function authenticateSnapshotEntry(
  rpc: PublicClient,
  entry: PublishedUpdate,
): Promise<PublishedUpdate> {
  const transaction = await rpc.getTransaction({ hash: entry.txHash });
  const call = decodeFunctionData({ abi: publicationAbi, data: transaction.input });
  if (call.functionName !== "publish" || call.args[0].payload !== entry.payload)
    throw new Error("Publication does not match transaction calldata");
  return {
    ...entry,
    authentication: {
      signature: call.args[0].payloadSignature,
      grantsHash: hashGrants(call.args[1]),
    },
  };
}

function payloadSignBytes(
  state: ReturnType<typeof decodeState>,
  registry: Address,
  payload: Hex,
  grantsHash: Hex,
) {
  return pqSignBytes(
    concat(
      commitMessage(
        {
          dbId: state.dbId,
          version: state.version,
          stateRoot: stateRoot(state),
          prevStateRoot: state.prevStateRoot,
        },
        registry,
      ),
      hexToBytes(keccak256(payload)),
      hexToBytes(grantsHash),
    ),
  );
}

export async function hasRegisteredKey(
  rpc: PublicClient,
  registry: Address,
  account: Address,
  publicKey: Uint8Array,
) {
  return rpc.readContract({
    address: registry,
    abi: publicationAbi,
    functionName: "isRegisteredTo",
    args: [account, hex0x(publicKey)],
  });
}

interface Database {
  head: ValidatedUpdate;
  snapshot: Snapshot;
  versions: VersionEntry[];
  mutations: ValidatedUpdate["mutation"][];
  envelopes: ValidatedUpdate["envelopes"];
}

function summary(db: Database): DatabaseSummary {
  return {
    dbId: db.head.state.dbId,
    head: db.head.state,
    memberCount: db.head.members.filter((m) => m.revokedVersion === null).length,
    createdAt: db.versions[0]!.committedAt,
    updatedAt: db.versions.at(-1)!.committedAt,
  };
}

async function parseUpdate(payload: Hex): Promise<SignedUpdate> {
  const data = hexToBytes(payload);
  const stream = new Blob([Uint8Array.from(data)]).stream();
  const decoded = data[0] === 0x1f ? stream.pipeThrough(new DecompressionStream("gzip")) : stream;
  const reader = decoded.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  for (let result = await reader.read(); !result.done; result = await reader.read()) {
    size += result.value.length;
    if (size > 1_000_000) {
      await reader.cancel();
      throw new Error("Decompressed publication exceeds the replay limit");
    }
    text += decoder.decode(result.value, { stream: true });
  }
  return JSON.parse(text + decoder.decode()) as SignedUpdate;
}

export function dianaApi(
  rpc: PublicClient,
  deployment: DianaDeployment,
  publisher?: DianaPublisher,
  seed?: PublicationSnapshot,
): SieveApi {
  const { registry, evmRpc } = deployment;
  const config: ServiceConfig = {
    chainId: "qorechain-diana",
    evmChainId: 9800,
    evmRpc,
    explorer: "https://explore.qore.network",
    registry,
    network: "diana",
  };
  let databases = new Map<string, Database>();
  let unavailable = new Map<Hex, unknown>();
  let through = BigInt(deployment.fromBlock) - 1n;
  let pending: Promise<void> | undefined;

  async function replay(logs: PublishedUpdate[], verifyPayload = false) {
    const next = new Map(databases);
    const errors = new Map(unavailable);
    for (const entry of logs) {
      if (errors.has(entry.dbKey)) continue;
      try {
        const update = await parseUpdate(entry.payload);
        if (dbKeyOf(update.dbId) !== entry.dbKey || String(update.state.version) !== entry.version)
          throw new Error("Publication identity mismatch");
        const previous = next.get(update.dbId);
        const head = validateUpdate(previous?.head ?? null, update, registry);
        if (verifyPayload) {
          const auth = entry.authentication;
          if (
            !auth ||
            !verify(
              head.signer,
              payloadSignBytes(head.state, registry, entry.payload, auth.grantsHash),
              hexToBytes(auth.signature),
            )
          ) {
            throw new Error("Snapshot payload signature is invalid");
          }
        }
        const snapshot = applyMutation(previous?.snapshot ?? emptySnapshot(), head.mutation);
        next.set(update.dbId, {
          head,
          snapshot,
          mutations: [...(previous?.mutations ?? []), head.mutation],
          envelopes: [...(previous?.envelopes ?? []), ...head.envelopes],
          versions: [
            ...(previous?.versions ?? []),
            {
              state: head.state,
              signer: head.signer,
              signature: head.signature,
              summary: head.summary,
              txHash: entry.txHash,
              blockNumber: Number(entry.block),
              committedAt: entry.timestamp,
            },
          ],
        });
      } catch (error) {
        errors.set(entry.dbKey, error);
      }
    }
    databases = next;
    unavailable = errors;
  }

  // Snapshot data is only a replay accelerator. A missing or modified update cannot match the live head.
  const initial = (async () => {
    if (seed?.registry.toLowerCase() === registry.toLowerCase()) {
      try {
        // Checkpoints generated before the unit marker stored milliseconds.
        const updates =
          seed.timestampUnit === "seconds"
            ? seed.updates
            : seed.updates.map((entry) => ({ ...entry, timestamp: entry.timestamp / 1000 }));
        await replay(updates, true);
        if (unavailable.size) throw new Error("Snapshot replay rejected");
        through = BigInt(seed.throughBlock);
      } catch {
        databases = new Map();
        unavailable = new Map();
      }
    }
  })();

  async function refresh() {
    if (pending) return pending;
    pending = (async () => {
      await initial;
      const target = await rpc.getBlockNumber({ cacheTime: 0 });
      if (target <= through) return;
      await replay(await readPublications(rpc, registry, through + 1n, target));
      through = target;
    })();
    try {
      await pending;
    } finally {
      pending = undefined;
    }
  }

  async function committed(dbId: string) {
    const [version, root] = await rpc.readContract({
      address: registry,
      abi: registryAbi,
      functionName: "head",
      args: [dbKeyOf(dbId)],
    });
    return version === 0n ? null : { version: Number(version), stateRoot: hexToBytes(root) };
  }

  async function get(dbId: string) {
    await refresh();
    const key = dbKeyOf(dbId);
    const error = unavailable.get(key);
    if (error) throw new Error("Encrypted publication failed verification", { cause: error });
    const db = databases.get(dbId);
    if (!db) throw new Error(`No encrypted publications found for ${dbId}`);
    return db;
  }

  async function submit(update: SignedUpdate): Promise<Commit> {
    if (!publisher) throw new Error("Connect a funded Diana publishing identity to submit updates");
    await refresh();
    const state = decodeState(update.state);
    const previous = databases.get(update.dbId);
    const live = await committed(update.dbId);
    if (
      live &&
      (!previous ||
        live.version !== previous.head.state.version ||
        !equalBytes(live.stateRoot, stateRoot(previous.head.state)))
    ) {
      throw new Error(
        "Local history differs from Diana. Reload the published history before writing.",
      );
    }
    const validated = validateUpdate(previous?.head ?? null, update, registry);
    if (!equalBytes(validated.signer, publisher.identity.signPublicKey))
      throw new Error("The publisher and update signer differ");
    const dbKey = dbKeyOf(update.dbId);
    const grants: { keyHash: Hex; allowed: boolean; signature: Hex }[] = [];
    if (previous && update.members) {
      const changed = validated.members.filter((member) => {
        const old = previous.head.members.find((m) => m.memberId === member.memberId);
        return canWrite(member) !== (!!old && canWrite(old));
      });
      if (changed.length) {
        const info = await rpc.readContract({
          address: registry,
          abi: publicationAbi,
          functionName: "info",
          args: [dbKey],
        });
        for (const [i, member] of changed.entries()) {
          const keyHash = keccak256(hex0x(member.signPublicKey));
          const allowed = canWrite(member);
          const message = writerMessage(
            {
              dbId: update.dbId,
              writerKeyHash: hexToBytes(keyHash),
              allowed,
              nonce: Number(info.writerNonce) + i,
            },
            registry,
          );
          grants.push({
            keyHash,
            allowed,
            signature: hex0x(sign(publisher.identity, pqSignBytes(message))),
          });
        }
      }
    }
    const encoded = new Blob([JSON.stringify(update)])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    const payload = hex0x(new Uint8Array(await new Response(encoded).arrayBuffer()));
    if (payload.length > 512_002)
      throw new Error(
        "This encrypted update exceeds 256,000 bytes. Split it into smaller batches.",
      );
    const root = stateRoot(state);
    const payloadMessage = payloadSignBytes(state, registry, payload, hashGrants(grants));
    const signature = bytes(update.signature, "signature", 4627);
    const receipt = await publisher.send(
      registry,
      encodeFunctionData({
        abi: publicationAbi,
        functionName: "publish",
        args: [
          {
            dbKey,
            version: BigInt(state.version),
            stateRoot: hex0x(root),
            prevRoot: hex0x(state.prevStateRoot),
            signerAccount: publisher.address,
            pubkey: hex0x(validated.signer),
            signature: hex0x(signature),
            payload,
            payloadSignature: hex0x(sign(publisher.identity, payloadMessage)),
          },
          grants,
        ],
      }),
    );
    if (receipt.status !== "success")
      throw new Error(`Diana rejected publication ${receipt.transactionHash}`);
    return {
      version: state.version,
      stateRoot: hex(root),
      txHash: receipt.transactionHash,
      blockNumber: Number(receipt.blockNumber),
    };
  }

  return {
    baseUrl: evmRpc,
    config: async () => config,
    async databases() {
      await refresh();
      return Array.from(databases.values(), summary);
    },
    async database(id) {
      return summary(await get(id));
    },
    create: submit,
    update: async (id, update) => {
      if (id !== update.dbId) throw new Error("Update database mismatch");
      return submit(update);
    },
    async versions(id) {
      return [...(await get(id)).versions].reverse();
    },
    async manifest(id, version) {
      const db = await get(id);
      if (version === undefined || version === db.head.state.version)
        return { state: db.head.state, manifest: manifestOf(db.snapshot) };
      const entry = db.versions.find((entry) => entry.state.version === version);
      if (!entry) throw new Error("Unknown database version");
      return {
        state: entry.state,
        manifest: manifestOf(db.mutations.slice(0, version).reduce(applyMutation, emptySnapshot())),
      };
    },
    async records(id, collection) {
      const { head, snapshot } = await get(id);
      const records = sortedRecords(snapshot);
      const prove = inclusionProver(records.map(recordLeaf));
      return {
        state: head.state,
        records: records.flatMap((record, i) =>
          record.collection === collection ? [{ record, proof: prove(i) }] : [],
        ),
      };
    },
    async query(id, collection, tokens) {
      const { head, snapshot } = await get(id);
      return { state: head.state, answer: answerQuery(snapshot, tokens, collection) };
    },
    async members(id) {
      return (await get(id)).head.members;
    },
    async keys(id, memberId) {
      return (await get(id)).envelopes.filter((e) => e.memberId === memberId);
    },
    async stats(id) {
      const { snapshot, versions } = await get(id);
      return {
        records: snapshot.records.size,
        ciphertextBytes: sortedRecords(snapshot).reduce(
          (total, r) => total + r.ciphertext.length,
          0,
        ),
        indexEntries: snapshot.postings.size,
        postingBytes: Array.from(snapshot.postings.values())
          .flatMap((p) => p.entries)
          .reduce((total, p) => total + p.label.length + p.value.length, 0),
        versions: versions.length,
      };
    },
    commitment: committed,
  };
}
