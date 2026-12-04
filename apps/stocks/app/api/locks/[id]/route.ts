/**
 * GET /api/locks/:id: ERC-721 metadata for a Stock Lock (StockLockManager's tokenURI base),
 * so wallets and marketplaces show what a transferred lock is.
 */
import {
  PRODUCT_NAMES,
  formatUnits,
  perShare,
  positions,
  stockLockManagerAbi,
} from "@certa/stock-locks";
import { NextResponse } from "next/server";
import { loadNetwork, publicClient } from "../../../../lib/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^\d{1,20}$/.test(id)) return NextResponse.json({ error: "Which lock?" }, { status: 400 });
  const loaded = loadNetwork();
  if (!loaded.ok) return NextResponse.json({ error: loaded.reason }, { status: 503 });
  const n = loaded.network;
  const client = publicClient(n);
  const lockId = BigInt(id);
  const owner = await client
    .readContract({
      address: n.deployment.stockLockManager,
      abi: stockLockManagerAbi,
      functionName: "ownerOf",
      args: [lockId],
    })
    .catch(() => null);
  if (!owner) return NextResponse.json({ error: "No such lock." }, { status: 404 });
  const p = (await positions(client, n.deployment, owner)).find((x) => x.lockId === lockId);
  if (!p) return NextResponse.json({ error: "No such lock." }, { status: 404 });
  const strike = (w: bigint) => `$${formatUnits(perShare(w, p.multiplierAtLock), 18, 2)}`;
  const band =
    p.lowerStrike === p.upperStrike
      ? strike(p.lowerStrike)
      : `${strike(p.lowerStrike)}–${strike(p.upperStrike)}`;
  const origin = new URL(req.url).origin;
  return NextResponse.json({
    name: `Stock Lock #${id}: ${p.direction === "long" ? "buy" : "sell"} ${p.symbol} at ${band}`,
    description:
      "A Certa Stock Lock on Base Sepolia (testnet): a cash-settled price lock on a US stock, settled in USDC against the Chainlink B20 NAV feed. The holder at maturity is paid. No shareholder rights; not available to US persons.",
    image: `${origin}/api/og`,
    external_url: origin,
    attributes: [
      { trait_type: "Stock", value: p.symbol },
      { trait_type: "Product", value: PRODUCT_NAMES[p.product] },
      { trait_type: "Direction", value: p.direction === "long" ? "Buy price" : "Sell price" },
      { trait_type: "Strike per share", value: band },
      { trait_type: "Status", value: p.status },
      { display_type: "date", trait_type: "Maturity", value: p.maturity },
    ],
  });
}
