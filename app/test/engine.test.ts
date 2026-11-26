// @vitest-environment node
import { describe, expect, test } from "vite-plus/test";
import { httpApi } from "@sieve/sdk";
import { SieveClient, verifyBundle } from "@sieve/sdk";
import { cardFromText, cardToText, newIdentity, recipientCardOf } from "@sieve/sdk";
import { serviceRegistry } from "@sieve/sdk";
import { createLocalService } from "./local-service.ts";

function setup() {
  const service = createLocalService();
  const api = httpApi("http://sieve.test", (input, init) =>
    service.handle(new Request(input, init)),
  );
  const make = (label: string) => new SieveClient(api, newIdentity(label), serviceRegistry(api));
  return { service, api, make };
}

const patients = {
  name: "patients",
  indexes: [
    { field: "ward", mode: "exact" as const },
    { field: "notes", mode: "keyword" as const },
  ],
};

describe("Sieve engine against the local service", () => {
  test("creates, writes, queries with proofs, edits and deletes", async () => {
    const { make } = setup();
    const owner = make("Owner");
    const s = await owner.createDatabase("clinic", patients);
    expect(s.collections.map((c) => c.name)).toEqual(["patients"]);
    await s.write("patients", [
      {
        type: "put",
        recordId: "p1",
        fields: { name: "Lin", ward: "B2", notes: "Chest pain, stable" },
      },
      { type: "put", recordId: "p2", fields: { name: "Chen", ward: "B2", notes: "Fracture" } },
      { type: "put", recordId: "p3", fields: { name: "Wu", ward: "C1", notes: "chest infection" } },
    ]);
    expect(s.head.state.version).toBe(2);
    const b2 = await s.query("patients", [{ field: "ward", mode: "exact", term: "B2" }]);
    expect(b2.rows.map((r) => r.recordId)).toEqual(["p1", "p2"]);
    expect(b2.report.listsProven).toBeGreaterThan(0);
    const chestB2 = await s.query("patients", [
      { field: "notes", mode: "keyword", term: "CHEST" },
      { field: "ward", mode: "exact", term: "B2" },
    ]);
    expect(chestB2.rows.map((r) => r.fields.name)).toEqual(["Lin"]);
    const none = await s.query("patients", [{ field: "ward", mode: "exact", term: "Z9" }]);
    expect(none.rows).toEqual([]);
    expect(none.report.absencesProven).toBe(1);

    await s.write("patients", [
      { type: "put", recordId: "p2", fields: { name: "Chen", ward: "C1", notes: "Fracture" } },
      { type: "delete", recordId: "p3" },
    ]);
    const c1 = await s.query("patients", [{ field: "ward", mode: "exact", term: "C1" }]);
    expect(c1.rows.map((r) => [r.recordId, r.revision])).toEqual([["p2", 2]]);
    expect((await s.list("patients")).map((r) => r.recordId)).toEqual(["p1", "p2"]);

    const history = await owner.verifyHistory("clinic", s.members);
    expect(history).toHaveLength(3);
    expect(history.every((h) => h.problems.length === 0)).toBe(true);

    const check = await verifyBundle(JSON.stringify(c1.bundle), owner.commitments);
    expect(check.committed).toBe("matches-head");
    expect(check.matches[0]!.recordIds).toEqual(["p2"]);
  });

  test("detects omitted records, dropped postings and rollback", async () => {
    const { make, service } = setup();
    const owner = make("Owner");
    const s = await owner.createDatabase("ledger", patients);
    await s.write("patients", [
      { type: "put", recordId: "a", fields: { ward: "X" } },
      { type: "put", recordId: "b", fields: { ward: "X" } },
    ]);
    service.attacks.omitRecord = true;
    await expect(s.list("patients")).rejects.toThrow(/omitted/);
    service.attacks.omitRecord = false;
    service.attacks.dropPosting = true;
    await expect(
      s.query("patients", [{ field: "ward", mode: "exact", term: "X" }]),
    ).rejects.toThrow(/incomplete|not in the committed/);
    service.attacks.dropPosting = false;
    service.attacks.rollback = true;
    await expect(owner.open("ledger")).rejects.toThrow(/Rollback detected/);
  });

  test("grants, revokes with key rotation, and rejects forged cards", async () => {
    const { make } = setup();
    const owner = make("Owner");
    const reader = make("Reader");
    const s = await owner.createDatabase("shared", patients);
    await s.write("patients", [{ type: "put", recordId: "old", fields: { ward: "A" } }]);
    const card = cardFromText(cardToText(recipientCardOf(reader.identity)));
    await s.grant(card, "reader");
    const rs = await reader.open("shared");
    expect((await rs.list("patients")).map((r) => r.recordId)).toEqual(["old"]);
    expect(rs.canWrite).toBe(false);

    await s.revoke(reader.identity.memberId);
    expect(s.head.state.epoch).toBe(1);
    await s.write("patients", [{ type: "put", recordId: "new", fields: { ward: "A" } }]);
    const hits = await s.query("patients", [{ field: "ward", mode: "exact", term: "A" }]);
    expect(hits.rows.map((r) => [r.recordId, r.epoch])).toEqual([
      ["new", 1],
      ["old", 0],
    ]);
    const revoked = await reader.open("shared");
    expect(revoked.keys.has(1)).toBe(false);
    await expect(revoked.list("patients")).rejects.toThrow(/epoch 1/);

    const forged = cardToText({ ...card, label: "Mallory" });
    expect(() => cardFromText(forged)).toThrow(/signature/);
  });
});

test("concurrent writes do not merge stale previous roots", async () => {
  const { make } = setup();
  const owner = make("Owner");
  const one = await owner.createDatabase("race", patients);
  const two = await owner.open("race");
  const writes = await Promise.allSettled([
    one.write("patients", [{ type: "put", recordId: "a", fields: { ward: "X" } }]),
    two.write("patients", [{ type: "put", recordId: "b", fields: { ward: "X" } }]),
  ]);
  expect(writes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  const current = await owner.open("race");
  expect(current.head.state.version).toBe(2);
  expect(await current.list("patients")).toHaveLength(1);
});
