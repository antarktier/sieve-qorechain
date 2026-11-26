import { createPublicClient, http } from "viem";

export const nativeChainId = "qorechain-diana";
export const diana = {
  evm: "https://evm-testnet.qore.host",
  rest: "https://api-testnet.qore.host",
  explorer: "https://explore.qore.network",
};
export const evm = createPublicClient({ transport: http(diana.evm) });
