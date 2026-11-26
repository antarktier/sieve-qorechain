import { mkdirSync, writeFileSync } from "node:fs";
import {
  authenticateSnapshotEntry,
  readPublications,
  type DianaDeployment,
  type PublicationSnapshot,
} from "@sieve/sdk";
import { evm } from "./network.ts";

const deployment: DianaDeployment = await Bun.file("deployments/diana.json").json();
const tip = await evm.getBlockNumber({ cacheTime: 0 });
const through = tip > 2n ? tip - 2n : tip;
const updates = await readPublications(
  evm,
  deployment.registry,
  BigInt(deployment.fromBlock),
  through,
);
const authenticated = [];
for (const update of updates) authenticated.push(await authenticateSnapshotEntry(evm, update));
const snapshot: PublicationSnapshot = {
  registry: deployment.registry,
  throughBlock: String(through),
  timestampUnit: "seconds",
  updates: authenticated,
};
mkdirSync("app/public", { recursive: true });
writeFileSync("app/public/snapshot.json", JSON.stringify(snapshot) + "\n");
console.log(`Saved ${updates.length} encrypted publications through Diana block ${through}`);
