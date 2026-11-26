import { strict as assert } from "node:assert";
import { writeFile } from "node:fs/promises";
import {
  answerQuery,
  applyMutation,
  emptySnapshot,
  generateEpochKey,
  prepareMutation,
  rootsOf,
  searchToken,
  toHex,
  tokenTag,
  verifyQuery,
  type WriteOp,
} from "@sieve/core";
import { percentile } from "@sieve/sdk";

const collection = "samples";
const dbId = "benchmark";

async function workload(count: number) {
  const key = generateEpochKey(dbId, 0);
  const records: WriteOp[] = Array.from({ length: count }, (_, i) => ({
    type: "put",
    recordId: `sample-${i}`,
    fields: {
      site: `site-${i % 20}`,
      note: i % 3 === 0 ? "eelgrass present" : "water clear",
      depth: i / 10,
    },
  }));
  const start = performance.now();
  const mutation = await prepareMutation(
    {
      dbId,
      collection,
      specs: [
        { field: "site", mode: "exact" },
        { field: "note", mode: "keyword" },
      ],
      current: key,
      epochKeys: new Map([[0, key]]),
      existing: new Map(),
      lists: async (tokens) => tokens.map(() => []),
    },
    records,
  );
  const snapshot = applyMutation(emptySnapshot(), mutation);
  const roots = rootsOf(snapshot);
  const buildMs = performance.now() - start;
  const answerMs: number[] = [];
  const verifyMs: number[] = [];
  let returned = 0;
  for (let i = 0; i < 40; i += 1) {
    const term = i % 20;
    const tokens = [searchToken(key, collection, "site", "exact", `site-${term}`)];
    const start = performance.now();
    const reply = answerQuery(snapshot, tokens, collection);
    const answered = performance.now();
    const result = verifyQuery(roots, tokens, reply, collection);
    assert.equal(result.records.size, count / 20);
    returned = result.records.size;
    if (i >= 5) {
      answerMs.push(answered - start);
      verifyMs.push(performance.now() - answered);
    }
  }
  const a = searchToken(key, collection, "site", "exact", "site-0");
  const b = searchToken(key, collection, "note", "keyword", "site-0");
  const nextEpoch = generateEpochKey(dbId, 1);
  const after = searchToken(nextEpoch, collection, "site", "exact", "site-0");
  const tags = [...snapshot.postings.values()].map((list) => list.entries.length);
  return {
    count,
    returned,
    buildMs,
    samples: answerMs.length,
    p50AnswerMs: percentile(
      answerMs.sort((a, b) => a - b),
      50,
    ),
    p90AnswerMs: percentile(answerMs, 90),
    p50VerifyMs: percentile(
      verifyMs.sort((a, b) => a - b),
      50,
    ),
    p90VerifyMs: percentile(verifyMs, 90),
    ciphertextBytes: [...snapshot.records.values()].reduce(
      (sum, r) => sum + r.ciphertext.length,
      0,
    ),
    postingBytes: [...snapshot.postings.values()]
      .flatMap((p) => p.entries)
      .reduce((sum, e) => sum + e.label.length + e.value.length, 0),
    leakage: {
      visiblePostingLists: tags.length,
      largestPostingList: Math.max(...tags),
      repeatedSearchLinks:
        toHex(tokenTag(a)) ===
        toHex(tokenTag(searchToken(key, collection, "site", "exact", "site-0"))),
      differentFieldLinks: toHex(tokenTag(a)) === toHex(tokenTag(b)),
      rotatedTagLinks: toHex(tokenTag(a)) === toHex(tokenTag(after)),
    },
  };
}

const benchmark = [];
for (const size of [100, 500, 1000]) benchmark.push(await workload(size));
const result = { runtime: `Bun ${Bun.version}`, benchmark };
await writeFile("docs/evaluation.json", JSON.stringify(result, null, 2) + "\n");
console.table(benchmark.map(({ leakage: _leakage, ...entry }) => entry));
