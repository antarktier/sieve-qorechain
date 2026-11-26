import type { evm } from "./network.ts";
import { formatEther, type Address, type Hex, type LocalAccount } from "viem";

export type Call = { to?: Address; data: Hex; value?: bigint };

/** Signs and sends a legacy transaction (Diana accepts legacy) and waits for success. */
export async function send(client: typeof evm, account: LocalAccount, call: Call, label: string) {
  const [gasPrice, nonce, chainId, balance] = await Promise.all([
    client.getGasPrice(),
    client.getTransactionCount({ address: account.address, blockTag: "pending" }),
    client.getChainId(),
    client.getBalance({ address: account.address }),
  ]);
  if (chainId !== 9800) throw new Error("Unexpected EVM chain ID");
  const estimate = await client.estimateGas({ account: account.address, ...call });
  const gas = (estimate * 13n) / 10n + 10_000n;
  const need = gas * gasPrice + (call.value ?? 0n);
  if (balance < need)
    throw new Error(
      `${account.address} needs ${formatEther(need - balance)} more QOR for ${label}`,
    );
  const serializedTransaction = await account.signTransaction({
    ...call,
    gas,
    gasPrice,
    nonce,
    chainId,
    type: "legacy",
  });
  const hash = await client.request({
    method: "eth_sendRawTransaction",
    params: [serializedTransaction],
  });
  const receipt = await client.waitForTransactionReceipt({
    hash,
    timeout: 120_000,
    checkReplacement: false,
  });
  if (receipt.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  return receipt;
}

export function transactionError(error: unknown) {
  let cause = error;
  while (cause && typeof cause === "object") {
    if (
      "details" in cause &&
      typeof cause.details === "string" &&
      cause.details.includes("window")
    ) {
      return "Open a registry-scoped Diana EVM window with enough fee allowance, then retry.";
    }
    if ("status" in cause && cause.status === 403)
      return "Diana RPC refused the publication. Try a smaller update.";
    cause = "cause" in cause ? cause.cause : undefined;
  }
  return undefined;
}
