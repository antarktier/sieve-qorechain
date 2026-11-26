import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { bytesToHex, formatEther, type Address, type Hex } from "viem";
import { identityFrom, roles, sieveAccounts } from "./identity.ts";
import {
  bankSend,
  nativeBalance,
  nativeCost,
  pqStatus,
  registration,
  openRegistryWindow,
  requireRegistered,
  sendNative,
} from "./native.ts";
import { diana, evm } from "./network.ts";
import { send } from "./transactions.ts";

function bytecode(name: string): Hex {
  return JSON.parse(readFileSync(`contracts/out/${name}.sol/${name}.json`, "utf8")).bytecode.object;
}

async function run() {
  const command = Bun.argv[2];
  const identities = sieveAccounts(command === "accounts");
  if (command === "accounts") {
    for (const identity of Object.values(identities))
      console.log(identity.role, identity.bech32, identity.account.address);
    return;
  }
  if ((await evm.getChainId()) !== 9800) throw new Error("Unexpected chain ID");
  if (command === "fund") {
    // Run under the shared faucet lock. Recover only faucet #1.
    const wallets = JSON.parse(readFileSync("/workspace/faucet-wallets/wallets.json", "utf8")) as {
      i: number;
      evm: Address;
      mnemonic: string;
    }[];
    const wallet = wallets.find((w) => w.i === 1);
    if (!wallet || wallet.evm.toLowerCase() !== "0xbfd751a0a6232b0fc5bc6c95ff2c1bf7120350cc")
      throw new Error("Unexpected faucet #1");
    const faucet = identityFrom("faucet #1", wallet.mnemonic);
    if (faucet.account.address.toLowerCase() !== wallet.evm.toLowerCase())
      throw new Error("Faucet recovery mismatch");
    await requireRegistered(faucet, false);
    for (const identity of Object.values(identities)) {
      const balance = await evm.getBalance({ address: identity.account.address });
      const target = identity.role === "owner" ? 3_000_000n : 1_000_000n;
      const amount = target - balance / 10n ** 12n;
      if (amount <= 0n) continue;
      const [native, onEvm] = await Promise.all([
        nativeBalance(faucet),
        evm.getBalance({ address: faucet.account.address }),
      ]);
      const reserve = 300_000_000n + amount + nativeCost(350000n);
      if (native < reserve || onEvm / 10n ** 12n < reserve)
        throw new Error(`Faucet reserve would fall below 300 QOR (balance ${formatEther(onEvm)})`);
      console.log(
        identity.role,
        "funding transaction",
        await sendNative(faucet, bankSend(faucet, identity.bech32, amount), amount, true, false),
      );
    }
    return;
  }
  if (command === "register") {
    for (const role of roles) {
      const identity = identities[role];
      const status = await pqStatus(identity);
      if (!status.possessionProven)
        console.log(
          role,
          "registration",
          await sendNative(identity, registration(identity), 0n, false),
        );
      await requireRegistered(identity);
      console.log(
        role,
        identity.account.address,
        "possession proven",
        bytesToHex(identity.pqc.publicKey).slice(0, 14),
      );
    }
    return;
  }
  if (command === "deploy") {
    const { owner } = identities;
    await requireRegistered(owner);
    console.log("EVM authorization", await openRegistryWindow(owner, []));
    const receipt = await send(
      evm,
      owner.account,
      { data: bytecode("SieveRegistry") },
      "Deploy SieveRegistry",
    );
    if (!receipt.contractAddress) throw new Error("Deployment receipt has no contract");
    const manifest = {
      registry: receipt.contractAddress,
      fromBlock: String(receipt.blockNumber),
      deployTx: receipt.transactionHash,
      evmRpc: diana.evm,
    };
    mkdirSync("deployments", { recursive: true });
    writeFileSync("deployments/diana.json", JSON.stringify(manifest, null, 2) + "\n");
    console.log(manifest);
    return;
  }
  if (command === "windows") {
    const { registry } = JSON.parse(readFileSync("deployments/diana.json", "utf8")) as {
      registry: Address;
    };
    for (const identity of Object.values(identities))
      console.log(
        identity.role,
        "EVM authorization",
        await openRegistryWindow(identity, [registry]),
      );
    return;
  }
  throw new Error("Usage: bun run diana accounts|fund|register|deploy|windows");
}

await run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message.split("\n")[0] : "Diana operation failed");
  process.exitCode = 1;
});
