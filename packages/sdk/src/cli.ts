#!/usr/bin/env bun
import { createPublicClient, http } from "viem";
import { chainRegistry, dianaApi, verifyBundle, type DianaDeployment } from "./index.ts";

try {
  const [command, target, ...extra] = Bun.argv.slice(2);
  if (!target || extra.length || (command !== "verify" && command !== "history")) {
    throw new Error("Usage: bun packages/sdk/src/cli.ts verify proof.json | history database-id");
  }
  const deployment: DianaDeployment = await Bun.file("deployments/diana.json").json();
  const rpc = createPublicClient({ transport: http(deployment.evmRpc) });
  const api = dianaApi(rpc, deployment);
  const commitments = chainRegistry(await api.config(), rpc);
  if (command === "verify") {
    const check = await verifyBundle(await Bun.file(target).text(), commitments);
    console.log(JSON.stringify(check, null, 2));
    if (check.committed === "unknown") process.exitCode = 1;
  } else {
    const versions = await api.versions(target);
    console.log(
      JSON.stringify(
        versions.map(({ state, txHash }) => ({
          version: state.version,
          epoch: state.epoch,
          txHash,
        })),
        null,
        2,
      ),
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message.split("\n")[0] : "Sieve operation failed");
  process.exitCode = 1;
}
