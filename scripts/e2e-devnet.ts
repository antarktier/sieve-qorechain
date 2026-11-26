import { setTimeout } from "node:timers/promises";
import { createPublicClient, http, encodeFunctionData, parseAbi, type Hex } from "viem";
import { hex0x } from "@sieve/core";
import { dianaAccount } from "@sieve/sdk";
import { ownerPhrase, readerPhrase } from "../app/e2e/fixtures.ts";
import { send } from "./transactions.ts";

const endpoint = "http://127.0.0.1:19623";
const rpc = createPublicClient({ transport: http(endpoint, { retryCount: 0 }) });
const owner = dianaAccount("Owner", ownerPhrase);
const reader = dianaAccount("Reader", readerPhrase);
const build = Bun.spawnSync(["forge", "build"], { stdout: "ignore", stderr: "inherit" });
if (build.exitCode !== 0) throw new Error("Could not build contracts");
const anvil = Bun.spawn(
  ["anvil", "--silent", "--chain-id", "9800", "--port", "19623", "--host", "127.0.0.1"],
  { stdout: "ignore" },
);
let browser: Bun.Subprocess | undefined;
const stop = () => {
  browser?.kill();
  anvil.kill();
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
const bytecode = async (name: string, part: "deployedBytecode" | "bytecode"): Promise<Hex> =>
  (await Bun.file(`contracts/out/${name}.sol/${name}.json`).json())[part].object;
const request = (method: string, params: string[]) => rpc.request({ method, params } as never);

try {
  for (let i = 0; i < 50; i += 1) {
    if ((await rpc.getChainId().catch(() => 0)) === 9800) break;
    await setTimeout(100);
  }
  if ((await rpc.getChainId()) !== 9800) throw new Error("Local Anvil unavailable");
  const verify = "0x0000000000000000000000000000000000000a01";
  const status = "0x0000000000000000000000000000000000000a02";
  const mock = await bytecode("MockDianaBrowser", "deployedBytecode");
  await request("anvil_setCode", [verify, mock]);
  await request("anvil_setCode", [status, mock]);
  await request("anvil_setBalance", [reader.account.address, "0x56bc75e2d63100000"]);
  const abi = parseAbi([
    "function setStatus(address account, bool registered, uint8 algorithmId, bytes pubkey, bool proven)",
  ]);
  for (const user of [owner, reader]) {
    await send(
      rpc,
      owner.account,
      {
        to: status,
        data: encodeFunctionData({
          abi,
          functionName: "setStatus",
          args: [user.account.address, true, 1, hex0x(user.identity.signPublicKey), true],
        }),
      },
      "Test registration",
    );
  }
  const { contractAddress } = await send(
    rpc,
    owner.account,
    { data: await bytecode("SieveRegistry", "bytecode") },
    "Deploy test registry",
  );
  if (!contractAddress) throw new Error("No registry on local Anvil");
  console.log("TEST-ONLY Anvil chain with a mock PQC precompile");
  browser = Bun.spawn(["vp", "dev", "--host", "127.0.0.1", "--port", "15297", "--strictPort"], {
    cwd: "app",
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      VITE_SIEVE_TEST_RPC: endpoint,
      VITE_SIEVE_TEST_REGISTRY: contractAddress,
    },
  });
  process.exitCode = await browser.exited;
} finally {
  stop();
}
