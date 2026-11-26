import { createPublicClient, http, type Address } from "viem";
import {
  chainRegistry,
  dianaApi,
  type DianaDeployment,
  type PublicationSnapshot,
} from "@sieve/sdk";
import deploymentJson from "../../deployments/diana.json";
import { diana } from "../../scripts/network.ts";

const testRpc = import.meta.env.DEV ? import.meta.env.VITE_SIEVE_TEST_RPC : undefined;
export const deployment: DianaDeployment = testRpc
  ? {
      registry: import.meta.env.VITE_SIEVE_TEST_REGISTRY as Address,
      fromBlock: "0",
      evmRpc: testRpc,
    }
  : { ...deploymentJson, registry: deploymentJson.registry as Address };
export const networkName = testRpc ? "Local devnet (automated tests)" : "Diana Testnet";
export const inTest = !!testRpc;
export const rpc = createPublicClient({ transport: http(deployment.evmRpc, { retryCount: 1 }) });
export const snapshot = !testRpc
  ? fetch("/snapshot.json")
      .then(async (r) => (r.ok ? ((await r.json()) as PublicationSnapshot) : undefined))
      .catch(() => undefined)
  : Promise.resolve(undefined);

export const publicDb = dianaApi(rpc, deployment, undefined, await snapshot);
export const commitments = chainRegistry(await publicDb.config(), rpc);
export const explorer = diana.explorer;
