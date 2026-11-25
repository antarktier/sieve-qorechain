import { randomBytes } from "@noble/hashes/utils.js";
import { aclRoot, normalizeAddress, openEpochKey, sealEpochKey, type KeyEnvelope, type Member, type Role } from "./acl.ts";
import {
  applyMutationToManifest,
  rootsOfManifest,
  verifyManifest,
  verifyQuery,
  VerificationError,
  type Manifest,
  type QueryAnswer,
  type RecordWithProof,
} from "./authdb.ts";
import { equalBytes, toHex } from "./bytes.ts";
import { commitMessage, signPq, verifyPq } from "./commit.ts";
import type { Identity } from "./identity.ts";
import { generateEpochKey, type EpochKey } from "./keys.ts";
import { verifyInclusion } from "./merkle.ts";
import { decryptRecord, recordLeaf, type EncryptedRecord, type RecordFields } from "./records.ts";
import { keywords, normalizeExact, searchToken, type IndexMode, type IndexSpec } from "./search.ts";
import { GENESIS_PREV_ROOT, stateRoot, type DatabaseState } from "./state.ts";
import { applySignedUpdate, type DatabaseHead, type SignedUpdate } from "./update.ts";
import { prepareMutation, type WriteOp } from "./writer.ts";

export const SCHEMA_COLLECTION = "__sieve";
export const SCHEMA_RECORD = "schema";

export interface FieldSpec {
  name: string;
  type: "text" | "number" | "boolean" | "date";
}
export interface CollectionSchema {
  name: string;
  fields: FieldSpec[];
  indexes: IndexSpec[];
}
export interface DatabaseSchema {
  name: string;
  collections: CollectionSchema[];
}

export interface HeadInfo {
  state: DatabaseState;
  members: Member[];
  envelopes: KeyEnvelope[];
}

export interface CommitReceipt {
  version: number;
  stateRoot: string;
  txHash?: string;
  blockNumber?: number;
}

/** How the client reaches the untrusted storage service. */
export interface Transport {
  head(dbId: string): Promise<HeadInfo>;
  manifest(dbId: string): Promise<{ state: DatabaseState; manifest: Manifest }>;
  query(dbId: string, collection: string, tokens: Uint8Array[]): Promise<{ state: DatabaseState; answer: QueryAnswer }>;
  records(dbId: string, collection: string, ids: string[]): Promise<{ state: DatabaseState; records: RecordWithProof[] }>;
  submit(update: SignedUpdate): Promise<CommitReceipt>;
  updates(dbId: string, fromVersion: number): Promise<SignedUpdate[]>;
}

/** Independent source of the latest committed state (the on-chain registry). */
export interface CommitmentSource {
  latest(dbId: string): Promise<{ version: number; stateRoot: Uint8Array } | null>;
}

export interface Freshness {
  /** Latest version anchored on chain (null when no chain source is configured). */
  anchoredVersion: number | null;
  /** Server versions newer than the chain head whose signatures and links verified. */
  pendingVersions: number;
}

export interface Condition {
  field: string;
  mode: IndexMode;
  term: string;
}

export interface QueryTimings {
  tokenMs: number;
  serverMs: number;
  verifyMs: number;
  decryptMs: number;
}

export interface VerifiedRow {
  recordId: string;
  revision: number;
  epoch: number;
  fields: RecordFields;
  ciphertextBytes: number;
}

export interface QueryResult {
  rows: VerifiedRow[];
  version: number;
  stateRoot: string;
  tokensSent: number;
  provenAbsentTokens: number;
  proofBytes: number;
  timings: QueryTimings;
  freshness: Freshness;
}

const now = () => performance.now();
export const randomRecordId = (): string => toHex(randomBytes(16));
export const randomDbId = (): string => toHex(randomBytes(32));

export interface SessionOptions {
  identity: Identity;
  transport: Transport;
  registry: string;
  chain?: CommitmentSource;
}

/**
 * Client cryptographic engine for one database. Holds epoch keys in memory only,
 * encrypts and indexes locally, verifies every server answer against the state
 * root anchored on QoreChain, and signs updates with the member's ML-DSA-87 key.
 */
export class SieveSession {
  readonly dbId: string;
  head: HeadInfo;
  schema: DatabaseSchema;
  freshness: Freshness = { anchoredVersion: null, pendingVersions: 0 };
  private readonly keys = new Map<number, EpochKey>();

  private constructor(
    private readonly options: SessionOptions,
    dbId: string,
    head: HeadInfo,
    schema: DatabaseSchema,
  ) {
    this.dbId = dbId;
    this.head = head;
    this.schema = schema;
  }

  get identity(): Identity {
    return this.options.identity;
  }

  get role(): Role | undefined {
    return this.head.members.find((m) => normalizeAddress(m.address) === this.identity.address)?.role;
  }

  epochKeys(): EpochKey[] {
    return [...this.keys.values()].sort((a, b) => a.epoch - b.epoch);
  }

  static async create(options: SessionOptions, schema: DatabaseSchema, dbId = randomDbId()): Promise<{ session: SieveSession; receipt: CommitReceipt }> {
    const owner: Member = {
      address: options.identity.address,
      role: "owner",
      mldsaPublicKey: options.identity.pq.publicKey,
      kemPublicKey: options.identity.seal.mlkemPublicKey,
      x25519PublicKey: options.identity.seal.x25519PublicKey,
    };
    const key = generateEpochKey(dbId, 0);
    const envelope = sealEpochKey(key, [owner]);
    const emptyState: DatabaseState = {
      dbId,
      version: 0,
      epoch: 0,
      recordsRoot: rootsOfManifest({ records: [], indexLeaves: [] }).recordsRoot,
      recordsCount: 0,
      indexRoot: rootsOfManifest({ records: [], indexLeaves: [] }).indexRoot,
      indexCount: 0,
      aclRoot: aclRoot([], []),
      prevStateRoot: GENESIS_PREV_ROOT,
    };
    const session = new SieveSession(options, dbId, { state: emptyState, members: [owner], envelopes: [] }, schema);
    session.keys.set(0, key);
    const mutation = await prepareMutation(
      {
        dbId,
        collection: SCHEMA_COLLECTION,
        specs: [],
        current: key,
        epochKeys: session.keys,
        existing: new Map(),
        lists: async (tokens) => tokens.map(() => []),
      },
      [{ type: "put", recordId: SCHEMA_RECORD, fields: { json: JSON.stringify(schema) } }],
    );
    const manifest = applyMutationToManifest({ records: [], indexLeaves: [] }, mutation);
    const roots = rootsOfManifest(manifest);
    const state: DatabaseState = {
      dbId,
      version: 1,
      epoch: 0,
      ...roots,
      aclRoot: aclRoot([owner], [envelope]),
      prevStateRoot: GENESIS_PREV_ROOT,
    };
    const update = session.sign(state, { mutation, members: [owner], envelopes: [envelope] });
    const receipt = await options.transport.submit(update);
    session.head = { state, members: [owner], envelopes: [envelope] };
    return { session, receipt };
  }

  static async open(options: SessionOptions, dbId: string): Promise<SieveSession> {
    const head = await options.transport.head(dbId);
    const session = new SieveSession(options, dbId, head, { name: "", collections: [] });
    await session.checkFreshness(head.state);
    session.unlockKeys();
    const [schemaRow] = await session.fetchRows(SCHEMA_COLLECTION, [SCHEMA_RECORD]);
    if (!schemaRow) throw new VerificationError("database has no schema record");
    session.schema = JSON.parse(String(schemaRow.fields.json)) as DatabaseSchema;
    return session;
  }

  private unlockKeys(): void {
    for (const envelope of this.head.envelopes) {
      if (this.keys.has(envelope.epoch)) continue;
      try {
        this.keys.set(envelope.epoch, openEpochKey(this.dbId, envelope, this.identity.seal));
      } catch {
        // Not a recipient of this envelope (e.g. joined later or was removed).
      }
    }
    if (this.keys.size === 0) throw new Error("this identity holds no key for the database");
  }

  /** Detects rollback (server behind chain) and forks (same version, different root). */
  async checkFreshness(state: DatabaseState): Promise<Freshness> {
    const root = stateRoot(state);
    const chain = this.options.chain ? await this.options.chain.latest(this.dbId) : undefined;
    if (!chain) {
      this.freshness = { anchoredVersion: chain === null ? 0 : null, pendingVersions: 0 };
      return this.freshness;
    }
    if (state.version < chain.version) {
      throw new VerificationError(`rollback: server is at version ${state.version}, chain at ${chain.version}`);
    }
    if (state.version === chain.version) {
      if (!equalBytes(root, chain.stateRoot)) throw new VerificationError("server state differs from the on-chain commitment");
      this.freshness = { anchoredVersion: chain.version, pendingVersions: 0 };
      return this.freshness;
    }
    const updates = await this.options.transport.updates(this.dbId, chain.version + 1);
    let prev = chain.stateRoot;
    let members = this.head.members;
    for (const update of updates) {
      if (!equalBytes(update.state.prevStateRoot, prev)) throw new VerificationError("pending update does not link to the chain head");
      const signer = members.find((m) => normalizeAddress(m.address) === normalizeAddress(update.signer.address));
      const message = commitMessage(
        { dbId: this.dbId, version: update.state.version, stateRoot: stateRoot(update.state), prevStateRoot: prev },
        this.options.registry,
      );
      if (!signer || signer.role === "reader" || !verifyPq(signer.mldsaPublicKey, message, update.signature)) {
        throw new VerificationError(`pending version ${update.state.version} is not signed by a writer`);
      }
      prev = stateRoot(update.state);
      members = update.members ?? members;
    }
    if (!equalBytes(prev, root)) throw new VerificationError("pending updates do not reach the served state");
    this.freshness = { anchoredVersion: chain.version, pendingVersions: updates.length };
    return this.freshness;
  }

  private async verifiedState(state: DatabaseState): Promise<void> {
    if (state.dbId !== this.dbId) throw new VerificationError("answer is for another database");
    if (state.version < this.head.state.version) {
      throw new VerificationError(`rollback: answer at version ${state.version}, already saw ${this.head.state.version}`);
    }
    if (state.version > this.head.state.version || !equalBytes(stateRoot(state), stateRoot(this.head.state))) {
      this.head = await this.options.transport.head(this.dbId);
      if (!equalBytes(stateRoot(this.head.state), stateRoot(state))) throw new VerificationError("answer state differs from head");
      this.unlockKeys();
    }
    await this.checkFreshness(state);
  }

  async refresh(): Promise<HeadInfo> {
    const head = await this.options.transport.head(this.dbId);
    await this.verifiedState(head.state);
    return this.head;
  }

  private decrypt(record: EncryptedRecord): VerifiedRow {
    const key = this.keys.get(record.epoch);
    if (!key) throw new Error(`no key for epoch ${record.epoch}; access to it was not granted`);
    return {
      recordId: record.recordId,
      revision: record.revision,
      epoch: record.epoch,
      fields: decryptRecord(key, record),
      ciphertextBytes: record.ciphertext.length + record.nonce.length,
    };
  }

  /** Fetches records by id, each checked against the committed records tree. */
  async fetchRows(collection: string, ids: string[]): Promise<VerifiedRow[]> {
    const { state, records } = await this.options.transport.records(this.dbId, collection, ids);
    await this.verifiedState(state);
    return records.map(({ record, proof }) => {
      if (proof.size !== state.recordsCount || !verifyInclusion(recordLeaf(record), proof, state.recordsRoot)) {
        throw new VerificationError(`record ${record.recordId} is not in the committed state`);
      }
      return this.decrypt(record);
    });
  }

  /** Lists a collection; completeness is checked against the verified manifest. */
  async list(collection: string): Promise<VerifiedRow[]> {
    const { state, manifest } = await this.options.transport.manifest(this.dbId);
    await this.verifiedState(state);
    verifyManifest(manifest, rootsOfState(state));
    const ids = manifest.records.filter((r) => r.collection === collection).map((r) => r.recordId);
    if (ids.length === 0) return [];
    const rows = await this.fetchRows(collection, ids);
    if (rows.length !== ids.length) throw new VerificationError("server omitted records from the listing");
    return rows;
  }

  private tokensFor(collection: string, condition: Condition): Uint8Array[] {
    const terms = condition.mode === "exact" ? [normalizeExact(condition.term)] : keywords(condition.term);
    if (terms.length === 0) throw new Error("search term has no indexable words");
    return this.epochKeys().flatMap((key) =>
      terms.map((term) => searchToken(key, collection, condition.field, condition.mode, term)),
    );
  }

  /** Verified conjunctive query over indexed fields. */
  async query(collection: string, conditions: Condition[]): Promise<QueryResult> {
    if (conditions.length === 0) throw new Error("add at least one condition");
    const spec = this.schema.collections.find((c) => c.name === collection);
    for (const condition of conditions) {
      if (!spec?.indexes.some((i) => i.field === condition.field && i.mode === condition.mode)) {
        throw new Error(`${collection}.${condition.field} has no ${condition.mode} index`);
      }
    }
    let t = now();
    const groups = conditions.map((condition) => {
      const tokens = this.tokensFor(collection, condition);
      const terms = condition.mode === "keyword" ? keywords(condition.term).length : 1;
      return { tokens, terms };
    });
    const tokens = groups.flatMap((g) => g.tokens);
    const tokenMs = now() - t;
    t = now();
    const { state, answer } = await this.options.transport.query(this.dbId, collection, tokens);
    const serverMs = now() - t;
    t = now();
    await this.verifiedState(state);
    const verified = verifyQuery(rootsOfState(state), tokens, answer, collection);
    // Each condition: union across epochs per term, intersection across a keyword's terms.
    let offset = 0;
    let matched: Set<string> | undefined;
    for (const group of groups) {
      const epochs = group.tokens.length / group.terms;
      const perTerm: Set<string>[] = Array.from({ length: group.terms }, () => new Set());
      for (let e = 0; e < epochs; e += 1) {
        for (let term = 0; term < group.terms; term += 1) {
          for (const id of verified.perToken[offset + e * group.terms + term]!.recordIds) perTerm[term]!.add(id);
        }
      }
      offset += group.tokens.length;
      const conditionIds = perTerm.reduce((acc, set) => new Set([...acc].filter((id) => set.has(id))));
      matched = matched ? new Set([...matched].filter((id) => conditionIds.has(id))) : conditionIds;
    }
    const verifyMs = now() - t;
    t = now();
    const rows = [...(matched ?? [])].sort().map((id) => {
      const record = verified.records.get(id);
      if (!record) throw new VerificationError(`server omitted matching record ${id}`);
      return this.decrypt(record);
    });
    const decryptMs = now() - t;
    return {
      rows,
      version: state.version,
      stateRoot: toHex(stateRoot(state)),
      tokensSent: tokens.length,
      provenAbsentTokens: verified.perToken.filter((p) => p.provenAbsent).length,
      proofBytes: JSON.stringify(answer, (_k, v: unknown) => (v instanceof Uint8Array ? toHex(v) : v)).length,
      timings: { tokenMs, serverMs, verifyMs, decryptMs },
      freshness: this.freshness,
    };
  }

  private sign(state: DatabaseState, parts: Omit<SignedUpdate, "dbId" | "state" | "signer" | "signature">): SignedUpdate {
    const message = commitMessage(
      { dbId: this.dbId, version: state.version, stateRoot: stateRoot(state), prevStateRoot: state.prevStateRoot },
      this.options.registry,
    );
    return {
      dbId: this.dbId,
      state,
      ...parts,
      signer: { address: this.identity.address, publicKey: this.identity.pq.publicKey },
      signature: signPq(this.identity.pq.secretKey, message),
    };
  }

  private currentKey(): EpochKey {
    const key = this.keys.get(this.head.state.epoch);
    if (!key) throw new Error("this identity has no key for the current epoch");
    return key;
  }

  private async commit(parts: {
    ops?: { collection: string; ops: WriteOp[] };
    members?: Member[];
    envelopes?: KeyEnvelope[];
    epoch?: number;
  }): Promise<CommitReceipt> {
    const { state: served, manifest } = await this.options.transport.manifest(this.dbId);
    await this.verifiedState(served);
    verifyManifest(manifest, rootsOfState(served));
    const epoch = parts.epoch ?? served.epoch;
    let mutation = { putRecords: [], deleteRecords: [], setPostings: [] } as SignedUpdate["mutation"];
    if (parts.ops) {
      const { collection, ops } = parts.ops;
      const spec = collection === SCHEMA_COLLECTION ? { indexes: [] } : this.schema.collections.find((c) => c.name === collection);
      if (!spec) throw new Error(`unknown collection ${collection}`);
      const present = new Set(manifest.records.filter((r) => r.collection === collection).map((r) => r.recordId));
      const touched = ops.map((op) => op.recordId).filter((id) => present.has(id));
      const existing = new Map(
        (touched.length ? (await this.options.transport.records(this.dbId, collection, touched)).records : []).map(({ record, proof }) => {
          if (!verifyInclusion(recordLeaf(record), proof, served.recordsRoot)) {
            throw new VerificationError(`record ${record.recordId} is not in the committed state`);
          }
          return [record.recordId, record] as const;
        }),
      );
      const key = this.keys.get(epoch);
      if (!key) throw new Error(`no key for epoch ${epoch}`);
      mutation = await prepareMutation(
        {
          dbId: this.dbId,
          collection,
          specs: spec.indexes,
          current: key,
          epochKeys: this.keys,
          existing,
          lists: async (tokens) => {
            if (tokens.length === 0) return [];
            const { state, answer } = await this.options.transport.query(this.dbId, collection, tokens);
            if (!equalBytes(stateRoot(state), stateRoot(served))) throw new VerificationError("state moved during update; retry");
            return verifyQuery(rootsOfState(state), tokens, answer, collection).perToken.map((p) => p.recordIds);
          },
        },
        ops,
      );
    }
    const next = applyMutationToManifest(manifest, mutation);
    const members = parts.members ?? this.head.members;
    const envelopes = [...this.head.envelopes, ...(parts.envelopes ?? [])];
    const state: DatabaseState = {
      dbId: this.dbId,
      version: served.version + 1,
      epoch,
      ...rootsOfManifest(next),
      aclRoot: aclRoot(members, envelopes),
      prevStateRoot: stateRoot(served),
    };
    const update = this.sign(state, {
      mutation,
      ...(parts.members ? { members } : {}),
      ...(parts.envelopes ? { envelopes: parts.envelopes } : {}),
    });
    const receipt = await this.options.transport.submit(update);
    this.head = { state, members, envelopes };
    return receipt;
  }

  put(collection: string, rows: { recordId?: string; fields: RecordFields }[]): Promise<CommitReceipt> {
    return this.commit({
      ops: { collection, ops: rows.map((row) => ({ type: "put", recordId: row.recordId ?? randomRecordId(), fields: row.fields })) },
    });
  }

  delete(collection: string, recordIds: string[]): Promise<CommitReceipt> {
    return this.commit({ ops: { collection, ops: recordIds.map((recordId) => ({ type: "delete", recordId })) } });
  }

  updateSchema(schema: DatabaseSchema): Promise<CommitReceipt> {
    this.schema = schema;
    return this.commit({
      ops: { collection: SCHEMA_COLLECTION, ops: [{ type: "put", recordId: SCHEMA_RECORD, fields: { json: JSON.stringify(schema) } }] },
    });
  }

  /**
   * Grants access by re-sealing epoch keys to the enlarged member set. With
   * `shareHistory` the new member can read every epoch this owner holds;
   * otherwise only the current epoch and later.
   */
  addMember(member: Member, options: { shareHistory?: boolean } = {}): Promise<CommitReceipt> {
    const address = normalizeAddress(member.address);
    if (this.head.members.some((m) => normalizeAddress(m.address) === address)) throw new Error("already a member");
    const members = [...this.head.members, { ...member, address }];
    const keys = options.shareHistory === false ? [this.currentKey()] : this.epochKeys();
    return this.commit({ members, envelopes: keys.map((key) => sealEpochKey(key, members)) });
  }

  /** Revokes access to future data: removes the member and rotates to a new epoch key. */
  removeMember(address: string): Promise<CommitReceipt> {
    const target = normalizeAddress(address);
    const members = this.head.members.filter((m) => normalizeAddress(m.address) !== target);
    if (members.length === this.head.members.length) throw new Error("not a member");
    return this.rotate(members);
  }

  /** Rotates to a fresh epoch key sealed only to the given (default: current) members. */
  async rotate(members: Member[] = this.head.members): Promise<CommitReceipt> {
    const epoch = this.head.state.epoch + 1;
    const key = generateEpochKey(this.dbId, epoch);
    this.keys.set(epoch, key);
    try {
      return await this.commit({ members, envelopes: [sealEpochKey(key, members)], epoch });
    } catch (error) {
      this.keys.delete(epoch);
      throw error;
    }
  }

  /** Replays the whole signed history from genesis and checks it reaches the head. */
  async auditHistory(): Promise<{ versions: number; head: string }> {
    const updates = await this.options.transport.updates(this.dbId, 1);
    let head: DatabaseHead | null = null;
    for (const update of updates) head = applySignedUpdate(head, update, this.options.registry);
    if (!head || !equalBytes(stateRoot(head.state), stateRoot(this.head.state))) {
      throw new VerificationError("history does not reach the current head");
    }
    return { versions: updates.length, head: toHex(stateRoot(head.state)) };
  }
}

export const rootsOfState = (state: DatabaseState) => ({
  recordsRoot: state.recordsRoot,
  recordsCount: state.recordsCount,
  indexRoot: state.indexRoot,
  indexCount: state.indexCount,
});
