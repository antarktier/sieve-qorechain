/**
 * Typed HTTP client for the Sieve service. The service is untrusted: this
 * module only decodes shapes; the engine verifies every answer.
 */
import type { DatabaseState, Manifest, QueryAnswer, RecordWithProof } from "@sieve/core";
import type { Member, Role } from "./acl.ts";
import {
  arr,
  bytes,
  decodeManifest,
  decodeQueryAnswer,
  decodeRecordWithProof,
  decodeState,
  hex,
  int,
  obj,
  str,
  WireError,
  type WireManifest,
  type WireMutation,
  type WireState,
} from "./wire.ts";

export interface ServiceConfig {
  chainId: string;
  evmChainId: number;
  evmRpc: string;
  explorer: string;
  /** Commitment registry contract on QoreChain EVM, or null when the service runs without a chain. */
  registry: `0x${string}` | null;
  network: "diana" | "local";
}

export interface DatabaseSummary {
  dbId: string;
  head: DatabaseState;
  memberCount: number;
  /** Unix seconds. */
  createdAt: number;
  /** Unix seconds. */
  updatedAt: number;
}

export interface VersionEntry {
  state: DatabaseState;
  signer: Uint8Array;
  signature: Uint8Array;
  /** Unix seconds. */
  committedAt: number;
  txHash: string | null;
  blockNumber: number | null;
  summary: { puts: number; deletes: number; postings: number; aclChanged: boolean };
}

export interface KeyEnvelope {
  memberId: string;
  epoch: number;
  envelope: Uint8Array;
}

export interface StorageStats {
  records: number;
  ciphertextBytes: number;
  indexEntries: number;
  postingBytes: number;
  versions: number;
}

export interface Commit {
  version: number;
  stateRoot: string;
  txHash: string | null;
  blockNumber: number | null;
}

export interface SignedUpdate {
  dbId: string;
  state: WireState;
  mutation: WireMutation;
  members?: WireMember[];
  envelopes?: { memberId: string; epoch: number; envelope: string }[];
  signer: string;
  signature: string;
}

export interface WireMember {
  memberId: string;
  label: string;
  role: Role;
  signPublicKey: string;
  mlkemPublicKey: string;
  x25519PublicKey: string;
  binding: string;
  addedVersion: number;
  revokedVersion: number | null;
}

export const encodeMember = (m: Member): WireMember => ({
  memberId: m.memberId,
  label: m.label,
  role: m.role,
  signPublicKey: hex(m.signPublicKey),
  mlkemPublicKey: hex(m.mlkemPublicKey),
  x25519PublicKey: hex(m.x25519PublicKey),
  binding: hex(m.binding),
  addedVersion: m.addedVersion,
  revokedVersion: m.revokedVersion,
});

function decodeRole(value: unknown): Role {
  if (value === "owner" || value === "writer" || value === "reader") return value;
  throw new WireError("member.role must be owner, writer or reader");
}

export function decodeMember(value: unknown): Member {
  const o = obj(value, "member");
  return {
    memberId: str(o.memberId, "member.memberId"),
    label: str(o.label, "member.label"),
    role: decodeRole(o.role),
    signPublicKey: bytes(o.signPublicKey, "member.signPublicKey", 2592),
    mlkemPublicKey: bytes(o.mlkemPublicKey, "member.mlkemPublicKey", 1568),
    x25519PublicKey: bytes(o.x25519PublicKey, "member.x25519PublicKey", 32),
    binding: bytes(o.binding, "member.binding"),
    addedVersion: int(o.addedVersion, "member.addedVersion"),
    revokedVersion:
      o.revokedVersion === null || o.revokedVersion === undefined
        ? null
        : int(o.revokedVersion, "member.revokedVersion"),
  };
}

const optInt = (v: unknown, what: string) => (v === null || v === undefined ? null : int(v, what));
const optStr = (v: unknown, what: string) => (v === null || v === undefined ? null : str(v, what));

function decodeSummary(value: unknown): DatabaseSummary {
  const o = obj(value, "database");
  return {
    dbId: str(o.dbId, "database.dbId"),
    head: decodeState(o.head),
    memberCount: int(o.memberCount, "database.memberCount"),
    createdAt: int(o.createdAt, "database.createdAt"),
    updatedAt: int(o.updatedAt, "database.updatedAt"),
  };
}

function decodeVersion(value: unknown): VersionEntry {
  const o = obj(value, "version");
  const s = obj(o.summary, "version.summary");
  return {
    state: decodeState(o.state),
    signer: bytes(o.signer, "version.signer", 2592),
    signature: bytes(o.signature, "version.signature"),
    committedAt: int(o.committedAt, "version.committedAt"),
    txHash: optStr(o.txHash, "version.txHash"),
    blockNumber: optInt(o.blockNumber, "version.blockNumber"),
    summary: {
      puts: int(s.puts, "summary.puts"),
      deletes: int(s.deletes, "summary.deletes"),
      postings: int(s.postings, "summary.postings"),
      aclChanged: s.aclChanged === true,
    },
  };
}

function decodeCommit(value: unknown): Commit {
  const o = obj(value, "commit");
  return {
    version: int(o.version, "commit.version"),
    stateRoot: str(o.stateRoot, "commit.stateRoot"),
    txHash: optStr(o.txHash, "commit.txHash"),
    blockNumber: optInt(o.blockNumber, "commit.blockNumber"),
  };
}

export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface SieveApi {
  readonly baseUrl: string;
  config(): Promise<ServiceConfig>;
  databases(): Promise<DatabaseSummary[]>;
  database(dbId: string): Promise<DatabaseSummary>;
  create(update: SignedUpdate): Promise<Commit>;
  versions(dbId: string): Promise<VersionEntry[]>;
  manifest(dbId: string, version?: number): Promise<{ state: DatabaseState; manifest: Manifest }>;
  records(
    dbId: string,
    collection: string,
  ): Promise<{ state: DatabaseState; records: RecordWithProof[] }>;
  query(
    dbId: string,
    collection: string,
    tokens: Uint8Array[],
  ): Promise<{ state: DatabaseState; answer: QueryAnswer }>;
  update(dbId: string, update: SignedUpdate): Promise<Commit>;
  members(dbId: string): Promise<Member[]>;
  keys(dbId: string, memberId: string): Promise<KeyEnvelope[]>;
  stats(dbId: string): Promise<StorageStats>;
  /** Commitment head the service reports; only used when no on-chain registry is configured. */
  commitment(dbId: string): Promise<{ version: number; stateRoot: Uint8Array } | null>;
}

export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function httpApi(
  baseUrl: string,
  fetcher: Fetcher = (input, init) => fetch(input, init),
): SieveApi {
  const base = baseUrl.replace(/\/$/, "");
  async function call(path: string, init?: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await fetcher(base + path, {
        ...init,
        headers: init?.body ? { "content-type": "application/json" } : undefined,
      });
    } catch {
      throw new ApiError(`Could not reach the Sieve service at ${base}.`, 0);
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError(
        `The service sent a response that is not JSON (HTTP ${res.status}).`,
        res.status,
      );
    }
    if (!res.ok) {
      const message =
        body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error
          : `HTTP ${res.status}`;
      throw new ApiError(message, res.status);
    }
    return body;
  }
  const post = (path: string, data: unknown) =>
    call(path, { method: "POST", body: JSON.stringify(data) });
  const db = (dbId: string) => `/v1/databases/${encodeURIComponent(dbId)}`;

  return {
    baseUrl: base,
    async config() {
      const o = obj(await call("/v1/config"), "config");
      const registry =
        o.registry === null || o.registry === undefined ? null : str(o.registry, "config.registry");
      if (registry !== null && !/^0x[0-9a-fA-F]{40}$/.test(registry))
        throw new WireError("config.registry must be an address");
      return {
        chainId: str(o.chainId, "config.chainId"),
        evmChainId: int(o.evmChainId, "config.evmChainId"),
        evmRpc: str(o.evmRpc, "config.evmRpc"),
        explorer: str(o.explorer, "config.explorer"),
        registry: registry as `0x${string}` | null,
        network: o.network === "local" ? "local" : "diana",
      };
    },
    async databases() {
      return arr(await call("/v1/databases"), "databases").map(decodeSummary);
    },
    async database(dbId) {
      return decodeSummary(await call(db(dbId)));
    },
    async create(update) {
      return decodeCommit(await post("/v1/databases", update));
    },
    async versions(dbId) {
      return arr(await call(`${db(dbId)}/versions`), "versions").map(decodeVersion);
    },
    async manifest(dbId, version) {
      const o = obj(
        await call(`${db(dbId)}/manifest${version === undefined ? "" : `?version=${version}`}`),
        "manifest response",
      );
      return { state: decodeState(o.state), manifest: decodeManifest(o.manifest) };
    },
    async records(dbId, collection) {
      const o = obj(
        await call(`${db(dbId)}/records?collection=${encodeURIComponent(collection)}`),
        "records response",
      );
      return {
        state: decodeState(o.state),
        records: arr(o.records, "records").map(decodeRecordWithProof),
      };
    },
    async query(dbId, collection, tokens) {
      const o = obj(
        await post(`${db(dbId)}/query`, { collection, tokens: tokens.map(hex) }),
        "query response",
      );
      return { state: decodeState(o.state), answer: decodeQueryAnswer(o.answer) };
    },
    async update(dbId, update) {
      return decodeCommit(await post(`${db(dbId)}/updates`, update));
    },
    async members(dbId) {
      return arr(await call(`${db(dbId)}/members`), "members").map(decodeMember);
    },
    async keys(dbId, memberId) {
      return arr(await call(`${db(dbId)}/keys?member=${encodeURIComponent(memberId)}`), "keys").map(
        (k) => {
          const o = obj(k, "key envelope");
          return {
            memberId: str(o.memberId, "envelope.memberId"),
            epoch: int(o.epoch, "envelope.epoch"),
            envelope: bytes(o.envelope, "envelope.envelope"),
          };
        },
      );
    },
    async stats(dbId) {
      const o = obj(await call(`${db(dbId)}/stats`), "stats");
      return {
        records: int(o.records, "stats.records"),
        ciphertextBytes: int(o.ciphertextBytes, "stats.ciphertextBytes"),
        indexEntries: int(o.indexEntries, "stats.indexEntries"),
        postingBytes: int(o.postingBytes, "stats.postingBytes"),
        versions: int(o.versions, "stats.versions"),
      };
    },
    async commitment(dbId) {
      const body = await call(`${db(dbId)}/commitment`);
      if (body === null) return null;
      const o = obj(body, "commitment");
      return {
        version: int(o.version, "commitment.version"),
        stateRoot: bytes(o.stateRoot, "commitment.stateRoot", 32),
      };
    },
  };
}

export type { WireManifest };
