/**
 * Browser wallets for the demo, behind one `sendCalls`:
 *
 * - Base Account (Base Sepolia only): sign in with a passkey smart wallet; every action is
 *   one batched `wallet_sendCalls` (EIP-5792), gas sponsored through /api/paymaster when a
 *   CDP paymaster is configured.
 * - A browser wallet (Coinbase Wallet, MetaMask, Rabby): one transaction per call.
 *
 * Every transaction carries the Base Builder Code as an ERC-8021 data suffix, when one is set.
 */
import type { Call } from "@certa/stock-locks";
import {
  concatHex,
  getAddress,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type Hash,
  type Hex,
  type PublicClient,
} from "viem";
import type { StocksNetwork } from "./network";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export type WalletKind = "base" | "injected";

export interface Connection {
  kind: WalletKind;
  address: Address;
  provider: EIP1193Provider;
}

type Request = (args: { method: string; params?: unknown }) => Promise<unknown>;
const req = (p: EIP1193Provider) => p.request as unknown as Request;

export async function connectBaseAccount(n: StocksNetwork, origin: string): Promise<Connection> {
  // The browser build: the default entry resolves to the Node build during SSR bundling.
  const { createBaseAccountSDK } = await import("@base-org/account/browser");
  const sdk = createBaseAccountSDK({
    appName: "Certa Stock Locks",
    appLogoUrl: `${origin}/api/icon`,
    appChainIds: [n.chainId],
  });
  const provider = sdk.getProvider() as unknown as EIP1193Provider;
  const accounts = (await req(provider)({ method: "eth_requestAccounts" })) as string[];
  if (!accounts[0]) throw new Error("Base Account returned no address.");
  await req(provider)({
    method: "wallet_switchEthereumChain",
    params: [{ chainId: numberToHex(n.chainId) }],
  }).catch(() => undefined);
  return { kind: "base", address: getAddress(accounts[0]), provider };
}

export async function connectInjected(n: StocksNetwork): Promise<Connection> {
  const provider = window.ethereum;
  if (!provider) {
    throw new Error(
      "No browser wallet found. Install Coinbase Wallet, MetaMask or Rabby, or use Base Account.",
    );
  }
  const accounts = (await req(provider)({ method: "eth_requestAccounts" })) as string[];
  if (!accounts[0]) throw new Error("The wallet returned no address.");
  await ensureChain(provider, n);
  return { kind: "injected", address: getAddress(accounts[0]), provider };
}

async function ensureChain(provider: EIP1193Provider, n: StocksNetwork): Promise<void> {
  const r = req(provider);
  const current = Number.parseInt((await r({ method: "eth_chainId" })) as string, 16);
  if (current === n.chainId) return;
  try {
    await r({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: numberToHex(n.chainId) }],
    });
  } catch {
    await r({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: numberToHex(n.chainId),
          chainName: n.chainName,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: [n.rpcUrl],
          ...(n.explorerUrl ? { blockExplorerUrls: [n.explorerUrl] } : {}),
        },
      ],
    });
  }
}

interface CallsStatus {
  status: number | string;
  receipts?: Array<{ transactionHash: Hash; status: string }>;
}

/** Send calls and wait until they are mined. Returns the transaction hashes. */
export async function sendCalls(
  c: Connection,
  n: StocksNetwork,
  calls: Call[],
  reader: PublicClient,
  origin: string,
): Promise<Hash[]> {
  // A lone call is simulated first, so a refusal shows the contract's reason instead of a
  // failed transaction. (A batch starts with an approval the later calls depend on.)
  if (calls.length === 1) {
    await reader.call({ account: c.address, to: calls[0]!.to, data: calls[0]!.data });
  }
  if (c.kind === "base") {
    const capabilities: Record<string, unknown> = {};
    if (n.sponsored) capabilities.paymasterService = { url: `${origin}/api/paymaster` };
    if (n.builderSuffix) capabilities.dataSuffix = { value: n.builderSuffix, optional: true };
    const sent = (await req(c.provider)({
      method: "wallet_sendCalls",
      params: [
        {
          version: "2.0.0",
          chainId: numberToHex(n.chainId),
          from: c.address,
          atomicRequired: true,
          calls: calls.map((x) => ({ to: x.to, data: x.data, value: "0x0" })),
          capabilities,
        },
      ],
    })) as string | { id: string };
    const id = typeof sent === "string" ? sent : sent.id;
    for (let i = 0; i < 90; i++) {
      const s = (await req(c.provider)({
        method: "wallet_getCallsStatus",
        params: [id],
      })) as CallsStatus;
      const code = typeof s.status === "number" ? s.status : s.status === "CONFIRMED" ? 200 : 100;
      if (code >= 400) throw new Error("The transaction failed on-chain.");
      if (code === 200) {
        const receipts = s.receipts ?? [];
        if (receipts.some((r) => r.status !== "0x1" && r.status !== "success")) {
          throw new Error("The transaction failed on-chain.");
        }
        return receipts.map((r) => r.transactionHash);
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error("Still waiting for the transaction. Refresh in a minute.");
  }

  await ensureChain(c.provider, n);
  const hashes: Hash[] = [];
  for (const call of calls) {
    const data: Hex = n.builderSuffix ? concatHex([call.data, n.builderSuffix]) : call.data;
    const hash = (await req(c.provider)({
      method: "eth_sendTransaction",
      params: [{ from: c.address, to: call.to, data }],
    })) as Hash;
    const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== "success") throw new Error("The transaction failed on-chain.");
    hashes.push(hash);
  }
  return hashes;
}
