/**
 * Sieve client engine. Runs entirely in the browser: encrypts and decrypts
 * records, derives search tokens, verifies every service answer against the
 * committed state, and signs updates with ML-DSA-87.
 */
import { open, seal } from "@qorechain/qoreseal";
import {
  commitMessage,
  NO_REGISTRY,
  pqSignBytes,
  decryptRecord,
  equalBytes,
  fromHex,
  GENESIS_PREV_ROOT,
  generateEpochKey,
  keywords,
  manifestOf,
  normalizeExact,
  prepareMutation,
  recordLeaf,
  rootsOfManifest,
  searchToken,
  stateRoot,
  toHex,
  utf8,
  VerificationError,
  verifyInclusion,
  verifyManifest,
  verifyQuery,
  emptySnapshot,
  type DatabaseState,
  type EncryptedRecord,
  type EpochKey,
  type IndexMode,
  type IndexSpec,
  type Manifest,
  type Mutation,
  type QueryAnswer,
  type RecordFields,
  type Roots,
  type WriteOp,
} from "@sieve/core";
import {
  aclRoot,
  canAdmin,
  canWrite,
  memberFromCard,
  sortMembers,
  verifyMembers,
  type Member,
  type Role,
} from "./acl.ts";
import {
  encodeMember,
  type KeyEnvelope,
  type SieveApi,
  type SignedUpdate,
  type VersionEntry,
} from "./api.ts";
import {
  CHAIN_ID,
  recipientCardOf,
  sign,
  verify,
  type Identity,
  type RecipientCard,
} from "./identity.ts";
import { manifestAfter, parseRecordLeaf } from "./manifest.ts";
import type { PerfLog, PerfOp } from "./perf.ts";
import type { CommitmentSource } from "./registry.ts";
import {
  decodeQueryAnswer,
  decodeState,
  encodeMutation,
  encodeQueryAnswer,
  encodeState,
  hex,
  WireError,
} from "./wire.ts";

export const SCHEMA_COLLECTION = "_schema";
const ENVELOPE_PURPOSE = "sieve/v1/epoch-key";
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

/**
 * Bytes an update's ML-DSA-87 signature covers: the QoreSign off-chain prefix plus the
 * registry's ABI-encoded commit message (database key, version, state root, previous root,
 * registry address, EVM chain id), so the SieveRegistry contract can verify the same
 * signature with the pqcVerify precompile. `registry` is the zero address without a chain.
 */
export const updateMessage = (state: DatabaseState, registry: string = NO_REGISTRY): Uint8Array =>
  pqSignBytes(
    commitMessage(
      {
        dbId: state.dbId,
        version: state.version,
        stateRoot: stateRoot(state),
        prevStateRoot: state.prevStateRoot,
      },
      registry,
    ),
  );
const envelopeAad = (dbId: string, epoch: number) => utf8(`sieve/v1|${dbId}|${epoch}`);

export const rootsOfState = (s: DatabaseState): Roots => ({
  recordsRoot: s.recordsRoot,
  recordsCount: s.recordsCount,
  indexRoot: s.indexRoot,
  indexCount: s.indexCount,
});

export function validateName(kind: string, name: string): void {
  if (!NAME_RE.test(name)) {
    throw new Error(
      `${kind} names use 1 to 48 lowercase letters, digits, hyphens or underscores, starting with a letter or digit.`,
    );
  }
}

export function validateField(name: string): void {
  if (!FIELD_RE.test(name))
    throw new Error(
      `Field "${name}" must start with a letter and use letters, digits or underscores.`,
    );
}

export interface TrustedHead {
  state: DatabaseState;
  stateRoot: Uint8Array;
  source: CommitmentSource["kind"];
  sourceLabel: string;
}

export interface Collection {
  name: string;
  indexes: IndexSpec[];
}

export interface DecryptedRow {
  recordId: string;
  revision: number;
  epoch: number;
  fields: RecordFields;
  ciphertextBytes: number;
  record: EncryptedRecord;
}

export interface QueryClause {
  field: string;
  mode: IndexMode;
  term: string;
}

export interface VerificationReport {
  /** Version and state root the answer was checked against. */
  version: number;
  stateRoot: string;
  source: CommitmentSource["kind"];
  tokens: number;
  /** Posting lists proven present and complete (Merkle path + committed length). */
  listsProven: number;
  /** Tokens proven absent via adjacent neighbours in the sorted index. */
  absencesProven: number;
  /** Records proven to be in the committed records tree. */
  recordsProven: number;
  verifyMs: number;
}

export interface QueryResult {
  rows: DecryptedRow[];
  report: VerificationReport;
  bundle: ProofBundle;
}

/** Everything a third party needs to re-check a query without any key. */
export interface ProofBundle {
  kind: "sieve-proof-bundle-v1";
  dbId: string;
  collection: string;
  state: ReturnType<typeof encodeState>;
  tokens: string[];
  answer: unknown;
}

export class SieveClient {
  constructor(
    readonly api: SieveApi,
    readonly identity: Identity,
    readonly commitments: CommitmentSource,
    readonly perf?: PerfLog,
  ) {}

  private record(op: PerfOp, dbId: string, started: number, verifyMs: number, bytes: number) {
    this.perf?.add({ op, dbId, ms: performance.now() - started, verifyMs, bytes, at: Date.now() });
  }

  /** Head reported by the service, accepted only if it matches the independent commitment. */
  async trustedHead(dbId: string, claimed?: DatabaseState): Promise<TrustedHead> {
    const [summary, committed] = await Promise.all([
      claimed ? Promise.resolve(null) : this.api.database(dbId),
      this.commitments.head(dbId),
    ]);
    const state = claimed ?? summary!.head;
    const root = stateRoot(state);
    if (!committed) throw new VerificationError(`No commitment exists for database ${dbId}.`);
    if (state.version < committed.version) {
      throw new VerificationError(
        `Rollback detected: the service serves version ${state.version}, but version ${committed.version} is committed.`,
      );
    }
    if (state.version !== committed.version || !equalBytes(root, committed.stateRoot)) {
      throw new VerificationError(
        `The service state for version ${state.version} does not match the committed state root.`,
      );
    }
    return {
      state,
      stateRoot: root,
      source: this.commitments.kind,
      sourceLabel: this.commitments.describe,
    };
  }

  async createDatabase(dbId: string, first: Collection): Promise<DatabaseSession> {
    validateName("Database", dbId);
    validateName("Collection", first.name);
    for (const spec of first.indexes) validateField(spec.field);
    const me = memberFromCard(recipientCardOf(this.identity), "owner", 1);
    const key = generateEpochKey(dbId, 0);
    const keys = new Map([[0, key]]);
    const schemaOps = await prepareMutation(
      {
        dbId,
        collection: SCHEMA_COLLECTION,
        specs: [],
        current: key,
        epochKeys: keys,
        existing: new Map(),
        lists: async () => [],
      },
      [{ type: "put", recordId: first.name, fields: { indexes: JSON.stringify(first.indexes) } }],
    );
    const roots = rootsOfManifest(manifestAfter(manifestOf(emptySnapshot()), schemaOps));
    const state: DatabaseState = {
      dbId,
      version: 1,
      epoch: 0,
      ...roots,
      aclRoot: aclRoot([me]),
      prevStateRoot: GENESIS_PREV_ROOT,
    };
    const update = this.signed(state, schemaOps, [me], this.sealEpoch(dbId, key, [me]));
    await this.api.create(update);
    return this.open(dbId);
  }

  sealEpoch(
    dbId: string,
    key: EpochKey,
    members: Member[],
  ): NonNullable<SignedUpdate["envelopes"]> {
    return members.map((m) => ({
      memberId: m.memberId,
      epoch: key.epoch,
      envelope: hex(
        seal({
          chainId: CHAIN_ID,
          purpose: ENVELOPE_PURPOSE,
          recipients: [{ mlkemPublicKey: m.mlkemPublicKey, x25519PublicKey: m.x25519PublicKey }],
          plaintext: key.rootKey,
          aad: envelopeAad(dbId, key.epoch),
        }),
      ),
    }));
  }

  signed(
    state: DatabaseState,
    mutation: Mutation,
    members?: Member[],
    envelopes?: SignedUpdate["envelopes"],
  ): SignedUpdate {
    const update: SignedUpdate = {
      dbId: state.dbId,
      state: encodeState(state),
      mutation: encodeMutation(mutation),
      signer: hex(this.identity.signPublicKey),
      signature: hex(sign(this.identity, updateMessage(state, this.commitments.registry))),
    };
    if (members) update.members = sortMembers(members).map(encodeMember);
    if (envelopes && envelopes.length) update.envelopes = envelopes;
    return update;
  }

  async open(dbId: string): Promise<DatabaseSession> {
    const started = performance.now();
    const head = await this.trustedHead(dbId);
    const [members, envelopes] = await Promise.all([
      this.api.members(dbId),
      this.api.keys(dbId, this.identity.memberId),
    ]);
    const t0 = performance.now();
    verifyMembers(members);
    if (!equalBytes(aclRoot(members), head.state.aclRoot)) {
      throw new VerificationError(
        "The member list does not match the committed access-control root.",
      );
    }
    const keys = this.openEnvelopes(dbId, envelopes);
    const session = new DatabaseSession(this, head, members, keys);
    await session.loadSchema();
    this.record("open", dbId, started, performance.now() - t0, 0);
    return session;
  }

  private openEnvelopes(dbId: string, envelopes: KeyEnvelope[]): Map<number, EpochKey> {
    const keys = new Map<number, EpochKey>();
    for (const env of envelopes) {
      if (env.memberId !== this.identity.memberId) continue;
      try {
        const rootKey = open({
          chainId: CHAIN_ID,
          purpose: ENVELOPE_PURPOSE,
          envelope: env.envelope,
          keys: this.identity.seal,
          aad: envelopeAad(dbId, env.epoch),
        });
        if (rootKey.length === 32) keys.set(env.epoch, { dbId, epoch: env.epoch, rootKey });
      } catch {
        // A tampered or foreign envelope is ignored; the epoch then reads as locked.
      }
    }
    return keys;
  }

  /** Re-checks the whole signed hash chain of versions. */
  async verifyHistory(dbId: string, members: Member[]): Promise<HistoryCheck[]> {
    const started = performance.now();
    const versions = await this.api.versions(dbId);
    const t0 = performance.now();
    const checks = checkHistory(versions, members, this.commitments.registry);
    this.record("verify-history", dbId, started, performance.now() - t0, 0);
    return checks;
  }

  timed = (op: PerfOp, dbId: string, started: number, verifyMs: number, bytes: number) =>
    this.record(op, dbId, started, verifyMs, bytes);
}

export interface HistoryCheck {
  entry: VersionEntry;
  stateRoot: string;
  signerLabel: string;
  problems: string[];
}

/** Hash-chain link, signature and signer-authorisation checks for every version (oldest first). */
export function checkHistory(
  versionsNewestFirst: VersionEntry[],
  members: Member[],
  registry: string = NO_REGISTRY,
): HistoryCheck[] {
  const oldestFirst = [...versionsNewestFirst].sort((a, b) => a.state.version - b.state.version);
  const byKey = new Map(members.map((m) => [toHex(m.signPublicKey), m]));
  let prev: Uint8Array = GENESIS_PREV_ROOT;
  let expected = 1;
  const out = oldestFirst.map((entry) => {
    const problems: string[] = [];
    const root = stateRoot(entry.state);
    if (entry.state.version !== expected) problems.push(`expected version ${expected}`);
    if (!equalBytes(entry.state.prevStateRoot, prev))
      problems.push("does not link to the previous state root");
    if (!verify(entry.signer, updateMessage(entry.state, registry), entry.signature))
      problems.push("ML-DSA-87 signature is invalid");
    const signer = byKey.get(toHex(entry.signer));
    if (!signer) problems.push("signer is not a member");
    else {
      const activeThen =
        signer.addedVersion <= entry.state.version &&
        (signer.revokedVersion === null || entry.state.version <= signer.revokedVersion);
      if (!activeThen) problems.push("signer was not an active member at this version");
      if (signer.role === "reader") problems.push("signer is a reader");
    }
    prev = root;
    expected = entry.state.version + 1;
    return {
      entry,
      stateRoot: toHex(root),
      signerLabel: signer?.label ?? "Unknown signer",
      problems,
    };
  });
  return out.reverse();
}

export class DatabaseSession {
  collections: Collection[] = [];

  constructor(
    readonly client: SieveClient,
    public head: TrustedHead,
    public members: Member[],
    readonly keys: Map<number, EpochKey>,
  ) {}

  get dbId(): string {
    return this.head.state.dbId;
  }

  get me(): Member | undefined {
    return this.members.find((m) => m.memberId === this.client.identity.memberId);
  }

  get currentKey(): EpochKey | undefined {
    return this.keys.get(this.head.state.epoch);
  }

  get canWrite(): boolean {
    const me = this.me;
    return !!me && canWrite(me) && !!this.currentKey;
  }

  get canAdmin(): boolean {
    const me = this.me;
    return !!me && canAdmin(me) && !!this.currentKey;
  }

  async loadSchema(): Promise<void> {
    const rows = await this.list(SCHEMA_COLLECTION, false);
    this.collections = rows
      .map((row) => {
        const raw = row.fields.indexes;
        let indexes: IndexSpec[] = [];
        try {
          const parsed = JSON.parse(typeof raw === "string" ? raw : "[]") as unknown;
          if (Array.isArray(parsed)) {
            indexes = parsed.filter(
              (s): s is IndexSpec =>
                !!s &&
                typeof s === "object" &&
                typeof (s as IndexSpec).field === "string" &&
                ((s as IndexSpec).mode === "exact" || (s as IndexSpec).mode === "keyword"),
            );
          }
        } catch {
          indexes = [];
        }
        return { name: row.recordId, indexes };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Verified manifest for the trusted head. */
  async manifest(): Promise<Manifest> {
    const { state, manifest } = await this.client.api.manifest(this.dbId, this.head.state.version);
    if (!equalBytes(stateRoot(state), this.head.stateRoot)) {
      throw new VerificationError("The service sent a manifest for a different state.");
    }
    verifyManifest(manifest, rootsOfState(this.head.state));
    return manifest;
  }

  /** Lists every record in a collection, proving membership and completeness. */
  async list(collection: string, timed = true): Promise<DecryptedRow[]> {
    const started = performance.now();
    const [{ state, records }, manifest] = await Promise.all([
      this.client.api.records(this.dbId, collection),
      this.manifest(),
    ]);
    const t0 = performance.now();
    if (!equalBytes(stateRoot(state), this.head.stateRoot)) {
      throw new VerificationError("The service listed records from a different state.");
    }
    const roots = rootsOfState(this.head.state);
    const expected = new Set(
      manifest.recordLeaves
        .filter((l) => parseRecordLeaf(l).collection === collection)
        .map((l) => toHex(l)),
    );
    const seen = new Set<string>();
    for (const { record, proof } of records) {
      const leaf = recordLeaf(record);
      if (record.collection !== collection || record.dbId !== this.dbId) {
        throw new VerificationError(`Record ${record.recordId} belongs to another collection.`);
      }
      if (proof.size !== roots.recordsCount || !verifyInclusion(leaf, proof, roots.recordsRoot)) {
        throw new VerificationError(`Record ${record.recordId} is not in the committed state.`);
      }
      seen.add(toHex(leaf));
    }
    for (const leaf of expected) {
      if (!seen.has(leaf)) {
        throw new VerificationError(
          `The service omitted record ${parseRecordLeaf(fromHex(leaf)).recordId}.`,
        );
      }
    }
    const rows = records
      .map(({ record }) => this.decrypt(record))
      .sort((a, b) => a.recordId.localeCompare(b.recordId));
    const verifyMs = performance.now() - t0;
    if (timed)
      this.client.timed(
        "list",
        this.dbId,
        started,
        verifyMs,
        records.reduce((n, r) => n + r.record.ciphertext.length, 0),
      );
    return rows;
  }

  private decrypt(record: EncryptedRecord): DecryptedRow {
    const key = this.keys.get(record.epoch);
    if (!key) throw new Error(`You do not hold the key for epoch ${record.epoch}.`);
    return {
      recordId: record.recordId,
      revision: record.revision,
      epoch: record.epoch,
      fields: decryptRecord(key, record),
      ciphertextBytes: record.nonce.length + record.ciphertext.length,
      record,
    };
  }

  /** Tokens for a clause under every epoch key held (older records keep older-epoch tokens). */
  tokensFor(collection: string, clause: QueryClause): Uint8Array[][] {
    validateField(clause.field);
    const terms = clause.mode === "exact" ? [normalizeExact(clause.term)] : keywords(clause.term);
    if (terms.length === 0 || terms[0] === "") throw new Error("Enter a search term.");
    return terms.map((term) =>
      [...this.keys.values()].map((key) =>
        searchToken(key, collection, clause.field, clause.mode, term),
      ),
    );
  }

  /**
   * Conjunctive query: every clause (and every keyword in a clause) must match.
   * Each token's posting list is proven complete, so missing matches are detected.
   */
  async query(collection: string, clauses: QueryClause[]): Promise<QueryResult> {
    const started = performance.now();
    if (clauses.length === 0) throw new Error("Add at least one condition.");
    const groups = clauses.flatMap((c) => this.tokensFor(collection, c));
    const tokens = groups.flat();
    const { state, answer } = await this.client.api.query(this.dbId, collection, tokens);
    const t0 = performance.now();
    const { report, verified } = this.verifyAnswer(state, collection, tokens, answer);
    let at = 0;
    let matches = null as Set<string> | null;
    for (const group of groups) {
      const union = new Set<string>();
      for (let i = 0; i < group.length; i += 1)
        for (const id of verified.perToken[at + i]!.recordIds) union.add(id);
      at += group.length;
      const previous: Set<string> | null = matches;
      matches = previous === null ? union : new Set([...previous].filter((id) => union.has(id)));
    }
    const rows = [...(matches ?? [])]
      .map((id) => verified.records.get(id))
      .filter((r): r is EncryptedRecord => !!r)
      .map((r) => this.decrypt(r))
      .sort((a, b) => a.recordId.localeCompare(b.recordId));
    const verifyMs = performance.now() - t0;
    this.client.timed(
      "query",
      this.dbId,
      started,
      verifyMs,
      answer.records.reduce((n, r) => n + r.record.ciphertext.length, 0),
    );
    return {
      rows,
      report: { ...report, verifyMs },
      bundle: {
        kind: "sieve-proof-bundle-v1",
        dbId: this.dbId,
        collection,
        state: encodeState(this.head.state),
        tokens: tokens.map(toHex),
        answer: encodeQueryAnswer(answer),
      },
    };
  }

  private verifyAnswer(
    state: DatabaseState,
    collection: string,
    tokens: Uint8Array[],
    answer: QueryAnswer,
  ) {
    if (!equalBytes(stateRoot(state), this.head.stateRoot)) {
      throw new VerificationError(
        "The service answered from a different state than the committed one.",
      );
    }
    const v = verifyQuery(rootsOfState(this.head.state), tokens, answer, collection);
    const report = {
      version: this.head.state.version,
      stateRoot: toHex(this.head.stateRoot),
      source: this.head.source,
      tokens: tokens.length,
      listsProven: v.perToken.filter((t) => !t.provenAbsent).length,
      absencesProven: v.perToken.filter((t) => t.provenAbsent).length,
      recordsProven: answer.records.length,
    };
    return { report, verified: v };
  }

  private async verifiedLists(collection: string, tokens: Uint8Array[]): Promise<string[][]> {
    if (tokens.length === 0) return [];
    const { state, answer } = await this.client.api.query(this.dbId, collection, tokens);
    if (!equalBytes(stateRoot(state), this.head.stateRoot))
      throw new VerificationError("Posting lists came from a different state.");
    return verifyQuery(rootsOfState(this.head.state), tokens, answer, collection).perToken.map(
      (t) => t.recordIds,
    );
  }

  private async commit(
    state: DatabaseState,
    mutation: Mutation,
    members?: Member[],
    envelopes?: SignedUpdate["envelopes"],
  ) {
    const update = this.client.signed(state, mutation, members, envelopes);
    const commit = await this.client.api.update(this.dbId, update);
    if (commit.stateRoot.replace(/^0x/, "") !== toHex(stateRoot(state))) {
      throw new VerificationError(
        "The service committed a different state root than the one you signed.",
      );
    }
    this.head = await this.client.trustedHead(this.dbId);
    if (members) this.members = sortMembers(members);
    return commit;
  }

  private nextState(
    manifest: Manifest,
    mutation: Mutation,
    patch: Partial<DatabaseState> = {},
  ): DatabaseState {
    const roots = rootsOfManifest(manifestAfter(manifest, mutation));
    return {
      dbId: this.dbId,
      version: this.head.state.version + 1,
      epoch: this.head.state.epoch,
      ...roots,
      aclRoot: this.head.state.aclRoot,
      prevStateRoot: this.head.stateRoot,
      ...patch,
    };
  }

  /** Encrypts, indexes, signs and commits a batch of record changes. */
  async write(collection: string, ops: WriteOp[]) {
    const started = performance.now();
    const key = this.currentKey;
    if (!this.canWrite || !key) throw new Error("Your role cannot write to this database.");
    const specs =
      collection === SCHEMA_COLLECTION
        ? []
        : this.collections.find((c) => c.name === collection)?.indexes;
    if (!specs) throw new Error(`Collection ${collection} does not exist.`);
    const touched = new Set(ops.map((o) => o.recordId));
    const current = await this.list(collection, false);
    const existing = new Map(
      current.filter((r) => touched.has(r.recordId)).map((r) => [r.recordId, r.record]),
    );
    const mutation = await prepareMutation(
      {
        dbId: this.dbId,
        collection,
        specs,
        current: key,
        epochKeys: this.keys,
        existing,
        lists: (tokens) => this.verifiedLists(collection, tokens),
      },
      ops,
    );
    const manifest = await this.manifest();
    const commit = await this.commit(this.nextState(manifest, mutation), mutation);
    this.client.timed(
      "write",
      this.dbId,
      started,
      0,
      mutation.putRecords.reduce((n, r) => n + r.ciphertext.length, 0),
    );
    return commit;
  }

  async createCollection(name: string, indexes: IndexSpec[]) {
    validateName("Collection", name);
    if (name === SCHEMA_COLLECTION) throw new Error("That collection name is reserved.");
    if (this.collections.some((c) => c.name === name))
      throw new Error(`Collection ${name} already exists.`);
    const fields = new Set<string>();
    for (const spec of indexes) {
      validateField(spec.field);
      const k = `${spec.field}:${spec.mode}`;
      if (fields.has(k)) throw new Error(`Field ${spec.field} is indexed twice as ${spec.mode}.`);
      fields.add(k);
    }
    const commit = await this.write(SCHEMA_COLLECTION, [
      { type: "put", recordId: name, fields: { indexes: JSON.stringify(indexes) } },
    ]);
    await this.loadSchema();
    return commit;
  }

  /** Grants a recipient access to every epoch you hold. */
  async grant(card: RecipientCard, role: Role) {
    if (!this.canAdmin) throw new Error("Only owners can change access.");
    const member = memberFromCard(card, role, this.head.state.version + 1);
    if (this.members.some((m) => m.memberId === member.memberId && m.revokedVersion === null)) {
      throw new Error(`${card.label} is already a member.`);
    }
    const members = [...this.members.filter((m) => m.memberId !== member.memberId), member];
    const envelopes = [...this.keys.values()].flatMap((key) =>
      this.client.sealEpoch(this.dbId, key, [member]),
    );
    const empty: Mutation = { putRecords: [], deleteRecords: [], setPostings: [] };
    const manifest = await this.manifest();
    return this.commit(
      this.nextState(manifest, empty, { aclRoot: aclRoot(members) }),
      empty,
      members,
      envelopes,
    );
  }

  /** Revokes a member and rotates to a new epoch so they cannot read future data. */
  async revoke(memberId: string) {
    if (!this.canAdmin) throw new Error("Only owners can change access.");
    if (memberId === this.client.identity.memberId) throw new Error("You cannot revoke yourself.");
    const nextVersion = this.head.state.version + 1;
    const members = this.members.map((m) =>
      m.memberId === memberId && m.revokedVersion === null
        ? { ...m, revokedVersion: nextVersion }
        : m,
    );
    return this.rotateWith(members);
  }

  /** Starts a new key epoch for all active members. */
  rotate() {
    if (!this.canAdmin) throw new Error("Only owners can rotate keys.");
    return this.rotateWith(this.members);
  }

  private async rotateWith(members: Member[]) {
    const epoch = this.head.state.epoch + 1;
    const key = generateEpochKey(this.dbId, epoch);
    const active = members.filter((m) => m.revokedVersion === null);
    const envelopes = this.client.sealEpoch(this.dbId, key, active);
    const empty: Mutation = { putRecords: [], deleteRecords: [], setPostings: [] };
    const manifest = await this.manifest();
    this.keys.set(epoch, key);
    try {
      return await this.commit(
        this.nextState(manifest, empty, { epoch, aclRoot: aclRoot(members) }),
        empty,
        members,
        envelopes,
      );
    } catch (error) {
      this.keys.delete(epoch);
      throw error;
    }
  }
}

export interface BundleCheck {
  version: number;
  stateRoot: string;
  committed: "matches-head" | "matches-signed-history" | "unknown";
  matches: { token: string; recordIds: string[]; absent: boolean }[];
}

/** Re-verifies an exported proof bundle with no keys, against the commitment source and history. */
export async function verifyBundle(
  text: string,
  commitments: CommitmentSource,
): Promise<BundleCheck> {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("The proof bundle is not valid JSON.");
  }
  if (raw.kind !== "sieve-proof-bundle-v1")
    throw new Error('The proof bundle must have kind "sieve-proof-bundle-v1".');
  if (typeof raw.collection !== "string" || !Array.isArray(raw.tokens))
    throw new WireError("The proof bundle is incomplete.");
  const state = decodeState(raw.state);
  const tokens = raw.tokens.map((t) => {
    if (typeof t !== "string") throw new WireError("tokens must be hex strings");
    return fromHex(t);
  });
  const answer = decodeQueryAnswer(raw.answer);
  const root = stateRoot(state);
  const v = verifyQuery(rootsOfState(state), tokens, answer, raw.collection);
  const head = await commitments.head(state.dbId);
  let committed: BundleCheck["committed"] = "unknown";
  if (head && head.version === state.version && equalBytes(head.stateRoot, root))
    committed = "matches-head";
  else if (
    head &&
    head.version > state.version &&
    commitments.rootAt &&
    equalBytes(await commitments.rootAt(state.dbId, state.version), root)
  ) {
    committed = "matches-signed-history";
  }
  return {
    version: state.version,
    stateRoot: toHex(root),
    committed,
    matches: v.perToken.map((t, i) => ({
      token: toHex(tokens[i]!).slice(0, 16),
      recordIds: t.recordIds,
      absent: t.provenAbsent,
    })),
  };
}
