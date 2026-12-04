/**
 * GET /api/market?symbol=AAPL: what a quote would be priced from. The Base mainnet Chainlink
 * NAV and multiplier, the Base Sepolia stand-in as the contracts see it, and the US market
 * session. Read-only: mirroring happens when a quote is asked for.
 */
import { marketState, perShare, readMarket, stockBySymbol } from "@certa/stock-locks";
import { NextResponse } from "next/server";
import { readMainnet } from "../../../lib/mirror";
import { loadNetwork, publicClient } from "../../../lib/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const stock = stockBySymbol(new URL(req.url).searchParams.get("symbol") ?? "");
  if (!stock) return NextResponse.json({ error: "Unknown stock." }, { status: 400 });
  const loaded = loadNetwork();
  if (!loaded.ok) return NextResponse.json({ error: loaded.reason }, { status: 503 });
  const [main, onchain] = await Promise.all([
    readMainnet(stock.symbol).catch(() => null),
    readMarket(publicClient(loaded.network), loaded.network.deployment, stock.symbol).catch(
      () => null,
    ),
  ]);
  const state = marketState(Date.now());
  const mainNav = main ? main.answer * 10n ** 10n : null;
  return NextResponse.json(
    {
      symbol: stock.symbol,
      name: stock.name,
      market: state,
      mainnet: main
        ? {
            navPerToken: mainNav!.toString(),
            navPerShare: perShare(mainNav!, main.multiplier).toString(),
            multiplier: main.multiplier.toString(),
            updatedAt: main.updatedAt,
            feed: stock.mainnetFeed,
          }
        : null,
      onchain: onchain
        ? {
            navPerToken: onchain.nav.toString(),
            updatedAt: onchain.navUpdatedAt,
            multiplier: onchain.multiplier.toString(),
            paused: onchain.oraclePaused,
          }
        : null,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
