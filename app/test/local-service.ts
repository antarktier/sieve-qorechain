/**
 * TEST-ONLY in-memory Sieve service implementing the HTTP contract in
 * COORDINATION.md. Used by the app's unit and e2e tests while the real
 * service (service/, owned by the backend worker) is built. It runs the real
 * @sieve/core engine and enforces the same checks a real service must:
 * ML-DSA-87 signature, signer authorisation, version/hash-chain linkage and
 * root recomputation. It is never bundled into the app.
 */
import {
  answerQuery,
  applyMutation,
  emptySnapshot,
  equalBytes,
  GENESIS_PREV_ROOT,
  manifestOf,
  proveRecord,
  rootsOf,
  sortedRecords,
  stateRoot,
  toHex,
  type DatabaseState,
  type Snapshot,
} from "@sieve/core";
import { aclRoot, canAdmin, canWrite, verifyMembers, type Member } from "../src/sdk/acl.ts";
import { decodeMember, encodeMember, type SignedUpdate, type WireMember } from "../src/sdk/api.ts";
import { updateMessage } from "../src/sdk/client.ts";
import { verify } from "../src/sdk/identity.ts";
import {
  bytes,
  decodeMutation,
  decodeState,
  encodeManifest,
  encodeQueryAnswer,
  encodeRecordWithProof,
  encodeState,
} from "../src/sdk/wire.ts";

interface Version {
  state: DatabaseState;
  snapshot: Snapshot;
  signer: string;
  signature: string;
  committedAt: number;
  summary: { puts: number; deletes: number; postings: number; aclChanged: boolean };
}

interface Db {
  versions: Version[];
  members: Member[];
  envelopes: { memberId: string; epoch: number; envelope: string }[];
  createdAt: number;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "content-type",
    },
  });

export function createLocalService(now: () => number = () => Math.floor(Date.now() / 1000)) {
  const dbs = new Map<string, Db>();

  function apply(db: Db | undefined, update: SignedUpdate): { db: Db; version: Version } {
    const state = decodeState(update.state);
    if (state.dbId !== update.dbId) throw new Error("dbId mismatch");
    const head = db?.versions.at(-1);
    const expectedVersion = head ? head.state.version + 1 : 1;
    if (state.version !== expectedVersion) throw new Error(`version must be ${expectedVersion}`);
    const prev = head ? stateRoot(head.state) : GENESIS_PREV_ROOT;
    if (!equalBytes(state.prevStateRoot, prev))
      throw new Error("prevStateRoot does not link to the head");
    const signer = bytes(update.signer, "signer", 2592);
    if (!verify(signer, updateMessage(state), bytes(update.signature, "signature")))
      throw new Error("invalid ML-DSA-87 signature");
    const members = update.members
      ? update.members.map((m: WireMember) => decodeMember(m))
      : (db?.members ?? []);
    if (update.members) verifyMembers(members);
    if (!equalBytes(aclRoot(members), state.aclRoot))
      throw new Error("aclRoot does not match members");
    const authority = head ? db!.members : members;
    const author = authority.find((m) => equalBytes(m.signPublicKey, signer));
    if (!author || !canWrite(author)) throw new Error("signer may not write");
    const aclChanged = !!head && !equalBytes(head.state.aclRoot, state.aclRoot);
    if ((aclChanged || (head && state.epoch !== head.state.epoch)) && !canAdmin(author))
      throw new Error("only owners change access");
    if (head && state.epoch < head.state.epoch) throw new Error("epoch cannot decrease");
    const mutation = decodeMutation(update.mutation);
    for (const r of mutation.putRecords) {
      if (r.dbId !== state.dbId || r.epoch !== state.epoch)
        throw new Error("records must use the current epoch");
    }
    const snapshot = applyMutation(head?.snapshot ?? emptySnapshot(), mutation);
    const roots = rootsOf(snapshot);
    if (
      !equalBytes(roots.recordsRoot, state.recordsRoot) ||
      !equalBytes(roots.indexRoot, state.indexRoot) ||
      roots.recordsCount !== state.recordsCount ||
      roots.indexCount !== state.indexCount
    ) {
      throw new Error("signed roots do not match the applied mutation");
    }
    const next: Db = db ?? { versions: [], members: [], envelopes: [], createdAt: now() };
    const version: Version = {
      state,
      snapshot,
      signer: update.signer,
      signature: update.signature,
      committedAt: now(),
      summary: {
        puts: mutation.putRecords.length,
        deletes: mutation.deleteRecords.length,
        postings: mutation.setPostings.length,
        aclChanged,
      },
    };
    next.versions.push(version);
    next.members = members;
    next.envelopes.push(...(update.envelopes ?? []));
    return { db: next, version };
  }

  const commit = (v: Version) => ({
    version: v.state.version,
    stateRoot: toHex(stateRoot(v.state)),
    txHash: null,
    blockNumber: null,
  });
  const summary = (dbId: string, db: Db) => ({
    dbId,
    head: encodeState(db.versions.at(-1)!.state),
    memberCount: db.members.filter((m) => m.revokedVersion === null).length,
    createdAt: db.createdAt,
    updatedAt: db.versions.at(-1)!.committedAt,
  });

  /** Test hooks to play a malicious server. */
  const attacks = { rollback: false, omitRecord: false, dropPosting: false };

  async function handle(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return json(null, 204);
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    try {
      if (parts[0] !== "v1") return json({ error: "not found" }, 404);
      if (parts[1] === "config") {
        return json({
          chainId: "qorechain-diana",
          evmChainId: 9800,
          evmRpc: "",
          explorer: "https://explore.qore.network",
          registry: null,
          network: "local",
        });
      }
      if (parts[1] !== "databases") return json({ error: "not found" }, 404);
      if (parts.length === 2 && request.method === "GET")
        return json([...dbs].map(([id, db]) => summary(id, db)));
      if (parts.length === 2 && request.method === "POST") {
        const update = (await request.json()) as SignedUpdate;
        if (dbs.has(update.dbId))
          return json({ error: `database ${update.dbId} already exists` }, 409);
        const { db, version } = apply(undefined, update);
        dbs.set(update.dbId, db);
        return json(commit(version));
      }
      const dbId = parts[2]!;
      const db = dbs.get(dbId);
      if (!db) return json({ error: `database ${dbId} not found` }, 404);
      const served =
        attacks.rollback && db.versions.length > 1 ? db.versions.at(-2)! : db.versions.at(-1)!;
      const route = parts[3];
      if (!route) return json({ ...summary(dbId, db), head: encodeState(served.state) });
      if (route === "commitment")
        return json({
          version: db.versions.at(-1)!.state.version,
          stateRoot: toHex(stateRoot(db.versions.at(-1)!.state)),
        });
      if (route === "versions") {
        return json(
          [...db.versions].reverse().map((v) => ({
            state: encodeState(v.state),
            signer: v.signer,
            signature: v.signature,
            committedAt: v.committedAt,
            txHash: null,
            blockNumber: null,
            summary: v.summary,
          })),
        );
      }
      if (route === "manifest") {
        const want = url.searchParams.get("version");
        const v = want ? db.versions.find((x) => x.state.version === Number(want)) : served;
        if (!v) return json({ error: "version not found" }, 404);
        return json({
          state: encodeState(v.state),
          manifest: encodeManifest(manifestOf(v.snapshot)),
        });
      }
      if (route === "records") {
        const collection = url.searchParams.get("collection") ?? "";
        let records = sortedRecords(served.snapshot).filter((r) => r.collection === collection);
        if (attacks.omitRecord) records = records.slice(1);
        return json({
          state: encodeState(served.state),
          records: records.map((r) =>
            encodeRecordWithProof(proveRecord(served.snapshot, collection, r.recordId)!),
          ),
        });
      }
      if (route === "query" && request.method === "POST") {
        const body = (await request.json()) as { collection: string; tokens: string[] };
        const answer = answerQuery(
          served.snapshot,
          body.tokens.map((t) => bytes(t, "token", 32)),
        );
        if (attacks.dropPosting) {
          for (const t of answer.tokens)
            if (t.kind === "present" && t.entries.length > 0) t.entries = t.entries.slice(1);
        }
        return json({ state: encodeState(served.state), answer: encodeQueryAnswer(answer) });
      }
      if (route === "updates" && request.method === "POST") {
        const { version } = apply(db, (await request.json()) as SignedUpdate);
        return json(commit(version));
      }
      if (route === "members") return json(db.members.map(encodeMember));
      if (route === "keys") {
        const member = url.searchParams.get("member");
        return json(db.envelopes.filter((e) => e.memberId === member));
      }
      if (route === "stats") {
        const records = [...served.snapshot.records.values()];
        const postings = [...served.snapshot.postings.values()];
        return json({
          records: records.length,
          ciphertextBytes: records.reduce((n, r) => n + r.ciphertext.length + r.nonce.length, 0),
          indexEntries: postings.reduce((n, p) => n + p.entries.length, 0),
          postingBytes: postings.reduce(
            (n, p) => n + p.entries.reduce((m, e) => m + e.label.length + e.value.length, 0),
            0,
          ),
          versions: db.versions.length,
        });
      }
      return json({ error: "not found" }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }

  return {
    handle,
    attacks,
    dbs,
    members: (dbId: string) => dbs.get(dbId)?.members.map(encodeMember),
  };
}

export type LocalService = ReturnType<typeof createLocalService>;
export { decodeState };
