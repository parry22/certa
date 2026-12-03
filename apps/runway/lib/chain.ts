/**
 * Read-only token balances of the company's wallet, straight from the configured chain's RPC.
 * Best effort: null when the RPC cannot be reached, so a page never fails because of it.
 */
import { appConfig } from "./config";

const BALANCE_OF = "0x70a08231";

async function balanceOf(rpcUrl: string, token: string, owner: string): Promise<bigint> {
  const data = BALANCE_OF + owner.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [{ to: token, data }, "latest"],
    }),
    signal: AbortSignal.timeout(2500),
    cache: "no-store",
  });
  const body = (await res.json()) as { result?: string };
  if (!body.result || !/^0x[0-9a-fA-F]*$/.test(body.result)) throw new Error("no result");
  return body.result === "0x" ? 0n : BigInt(body.result);
}

export interface Balances {
  usdc: string;
  eurc: string;
}

export async function walletBalances(wallet: string | null | undefined): Promise<Balances | null> {
  if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) return null;
  const c = appConfig();
  if (!c.tokens.EURC) return null;
  try {
    const [usdc, eurc] = await Promise.all([
      balanceOf(c.chain.rpcUrl, c.tokens.USDC.address, wallet),
      balanceOf(c.chain.rpcUrl, c.tokens.EURC.address, wallet),
    ]);
    return { usdc: usdc.toString(), eurc: eurc.toString() };
  } catch {
    return null;
  }
}
