/**
 * POST /api/paymaster: ERC-7677 paymaster proxy for Base Account's `paymasterService`
 * capability. The CDP paymaster URL carries an API key, so it stays on the server
 * (CDP_PAYMASTER_URL) and the wallet is pointed here. Only the two ERC-7677 methods on Base
 * Sepolia pass; which contracts get sponsored is the CDP project's allowlist (the Stock Locks
 * contracts and test USDC).
 */
import { NextResponse } from "next/server";
import { paymasterUrl } from "../../../lib/server";

export const dynamic = "force-dynamic";

const METHODS = new Set(["pm_getPaymasterStubData", "pm_getPaymasterData"]);
const BASE_SEPOLIA_HEX = "0x14a34";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

const rpcError = (id: unknown, status: number, message: string) =>
  NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, error: { code: -32601, message } },
    { status, headers: CORS },
  );

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(req: Request) {
  const upstream = paymasterUrl();
  if (!upstream) return rpcError(null, 503, "Gas sponsorship is not configured.");
  const text = await req.text();
  if (text.length > 64_000) return rpcError(null, 413, "Request too large.");
  let body: { id?: unknown; method?: unknown; params?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return rpcError(null, 400, "Send JSON-RPC.");
  }
  if (typeof body.method !== "string" || !METHODS.has(body.method)) {
    return rpcError(body.id, 400, "Only ERC-7677 paymaster methods are proxied.");
  }
  const chainId = Array.isArray(body.params) ? body.params[2] : undefined;
  if (typeof chainId !== "string" || chainId.toLowerCase() !== BASE_SEPOLIA_HEX) {
    return rpcError(body.id, 400, "Only Base Sepolia is sponsored.");
  }
  const res = await fetch(upstream, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: text,
  });
  return new NextResponse(await res.text(), {
    status: res.status,
    headers: { "content-type": "application/json", ...CORS },
  });
}
