import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  SieveClient,
  chainRegistry,
  dianaApi,
  hasRegisteredKey,
  recipientCardOf,
  verifyBundle,
  type DianaDeployment,
} from "@sieve/sdk";
import { sieveAccounts } from "./identity.ts";
import { evm } from "./network.ts";
import { send } from "./transactions.ts";

try {
  const deployment: DianaDeployment = await Bun.file("deployments/diana.json").json();
  const { owner, collaborator } = sieveAccounts();
  const client = async (account: typeof owner) => {
    assert(
      await hasRegisteredKey(
        evm,
        deployment.registry,
        account.account.address,
        account.identity.signPublicKey,
      ),
    );
    const api = dianaApi(evm, deployment, {
      address: account.account.address,
      identity: account.identity,
      send: (to, data) => send(evm, account.account, { to, data }, "Publish encrypted update"),
    });
    return new SieveClient(api, account.identity, chainRegistry(await api.config()));
  };

  const dbId = Bun.argv[2] ?? "estuary-survey";
  const operator = await client(owner);
  const writer = await client(collaborator);
  const existing = await operator.commitments.head(dbId);
  const session = existing
    ? await operator.open(dbId)
    : await operator.createDatabase(dbId, {
        name: "samples",
        indexes: [
          { field: "site", mode: "exact" },
          { field: "notes", mode: "keyword" },
        ],
      });
  console.log(dbId, "created", session.head.state.version);
  if (session.head.state.version === 1)
    await session.write("samples", [
      {
        type: "put",
        recordId: "S-01",
        fields: { site: "north", salinity: 24.8, notes: "Tidal channel, eelgrass present" },
      },
      {
        type: "put",
        recordId: "S-02",
        fields: { site: "north", salinity: 26.1, notes: "Channel margin, clear water" },
      },
      {
        type: "put",
        recordId: "S-03",
        fields: { site: "south", salinity: 19.4, notes: "Eelgrass close to bank" },
      },
    ]);
  const query = [
    { field: "site", mode: "exact" as const, term: "north" },
    { field: "notes", mode: "keyword" as const, term: "eelgrass" },
  ];
  const result = await session.query("samples", query);
  assert.deepEqual(
    result.rows.map((row) => row.recordId),
    session.head.state.version < 4
      ? ["S-01"]
      : session.head.state.version < 6
        ? ["S-01", "S-02"]
        : ["S-01", "S-02", "S-04"],
  );
  const proof = JSON.stringify(result.bundle);
  assert.equal((await verifyBundle(proof, operator.commitments)).committed, "matches-head");
  console.log(
    "Exact-match AND keyword query and independent proof verified",
    result.report.version,
  );
  if (session.head.state.version === 2)
    await session.grant(recipientCardOf(collaborator.identity), "writer");
  const writable = await writer.open(dbId);
  if (writable.head.state.version === 3)
    await writable.write("samples", [
      {
        type: "put",
        recordId: "S-02",
        fields: { site: "north", salinity: 26.2, notes: "Eelgrass along the channel margin" },
      },
      { type: "delete", recordId: "S-03" },
    ]);
  const refreshed = await operator.open(dbId);
  if (refreshed.head.state.version === 4) {
    assert.deepEqual(
      (await refreshed.query("samples", query)).rows.map((row) => row.recordId),
      ["S-01", "S-02"],
    );
    await refreshed.revoke(collaborator.identity.memberId);
  }
  if (refreshed.head.state.version === 5)
    await refreshed.write("samples", [
      {
        type: "put",
        recordId: "S-04",
        fields: { site: "north", salinity: 22.5, notes: "Eelgrass after tide change" },
      },
    ]);
  const revoked = await writer.open(dbId);
  assert.equal(revoked.canWrite, false);
  assert.deepEqual(
    (await revoked.query("samples", query)).rows.map((row) => row.recordId),
    ["S-01", "S-02"],
  );
  assert.deepEqual(
    (await refreshed.query("samples", query)).rows.map((row) => row.recordId),
    ["S-01", "S-02", "S-04"],
  );
  const history = await operator.verifyHistory(dbId, refreshed.members);
  assert(history.every((entry) => entry.problems.length === 0));
  const finalProof = (await refreshed.query("samples", query)).bundle;
  mkdirSync("app/public", { recursive: true });
  writeFileSync("app/public/demo-proof.json", JSON.stringify(finalProof) + "\n");
  const demo = {
    dbId,
    registry: deployment.registry,
    proofVersion: result.report.version,
    versions: history.map(({ entry, stateRoot }) => ({
      version: entry.state.version,
      txHash: entry.txHash,
      stateRoot,
    })),
  };
  mkdirSync("docs", { recursive: true });
  writeFileSync("docs/diana-demo.json", JSON.stringify(demo, null, 2) + "\n");
  console.log("Writer grant, edits, deletion, revocation and future-epoch access verified", demo);
} catch (error) {
  const e = error as { shortMessage?: string; status?: number; message?: string };
  let cause = error as
    | { cause?: unknown; details?: string; status?: number; name?: string }
    | undefined;
  while (cause) {
    console.error(
      cause.name,
      cause.status ?? "",
      cause.details?.split("\n")[0]?.slice(0, 160) ?? "",
    );
    cause = cause.cause as typeof cause;
  }
  console.error(e.shortMessage ?? e.message?.split("\n")[0] ?? "Demo failed", e.status ?? "");
  process.exitCode = 1;
}
