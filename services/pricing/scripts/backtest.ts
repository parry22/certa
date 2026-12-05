/**
 * Backtest: replays 12 months of daily EUR/USD (ECB reference rates) through the pricing
 * formula and reports what the fee and the risk buffer would have earned, what hedging would
 * have cost, and what an unhedged book would have won or lost.
 *
 *   pnpm --filter @certa/pricing backtest            (writes docs/backtest.md)
 *
 * Each business day, for each tenor, one 10,000 USDC lock on each side is quoted at that day's
 * spot (EURC per USDC = 1 / USD-per-EUR). At maturity the realised spot is the first ECB fixing
 * on or after the maturity date. Assumptions: reference rates constant at the configured
 * values; volatility is the trailing 30-business-day realised volatility (the configured
 * default before 30 days exist); depth 2M USDC; net exposure zero. Weekend fixings do not
 * exist, so 1-day locks opened on a Friday settle against Monday's fixing.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "@certa/config";
import { DEFAULT_PARAMS, WAD, div, parseWad, priceLock, type Side } from "@certa/pricing-model";

const root = new URL("../../../", import.meta.url);
const snapshot = JSON.parse(
  readFileSync(new URL("apps/web/data/eurusd-ecb.json", root), "utf8"),
) as {
  observations: { date: string; usdPerEur: string }[];
};
const config = loadConfig({ DATABASE_URL: "x", REDIS_URL: "x" }, { localDeploymentsFile: null });
const m = config.pricing.model;
const params = {
  ...DEFAULT_PARAMS,
  rateBase: parseWad(m.rateBase),
  rateQuote: parseWad(m.rateQuote),
  bufferK: parseWad(m.bufferK),
};

/**
 * A perp venue whose funding tracks the rate gap (no arbitrage): the funding a year at which
 * the hedge locks the fair forward, S / (1 + φ·t) = F, so φ = (r_USD − r_EUR) / (1 + r_EUR·t).
 */
function carry(seconds: number): bigint {
  const t = (BigInt(seconds) * WAD) / 31_536_000n;
  return div(
    (params.rateBase - params.rateQuote) * WAD,
    WAD + (params.rateQuote * t) / WAD,
    "halfEven",
  );
}

const obs = snapshot.observations.map((o) => ({
  t: Date.parse(`${o.date}T13:15:00Z`) / 1000, // 14:15 CET fixing
  date: o.date,
  spot: div(WAD * WAD, parseWad(o.usdPerEur), "halfEven"), // EURC per USDC
}));

function realisedVol(i: number): bigint {
  if (i < 30) return parseWad(m.volatility);
  const r: number[] = [];
  for (let k = i - 29; k <= i; k++) {
    r.push(Math.log(Number(obs[k]!.spot) / Number(obs[k - 1]!.spot)));
  }
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1));
  return parseWad((sd * Math.sqrt(252)).toFixed(12));
}

const NOTIONAL = 10_000_000_000n; // 10,000 USDC
const TENORS = [
  { label: "1 day", seconds: 86_400 },
  { label: "7 days", seconds: 7 * 86_400 },
  { label: "30 days", seconds: 30 * 86_400 },
  { label: "60 days", seconds: 60 * 86_400 },
];
const usd = (minor: bigint) => {
  const neg = minor < 0n;
  const a = neg ? -minor : minor;
  const s = `${(a / 1_000_000n).toLocaleString("en-US")}.${((a % 1_000_000n) / 10_000n).toString().padStart(2, "0")}`;
  return `${neg ? "−" : ""}$${s}`;
};

interface Row {
  tenor: string;
  side: Side;
  locks: number;
  fees: bigint;
  buffer: bigint;
  hedgeCost: bigint;
  hedgedPnl: bigint;
  unhedged: bigint;
  worstUnhedged: bigint;
  lossDays: number;
}
const rows: Row[] = [];

for (const tenor of TENORS) {
  for (const side of ["sell_base", "buy_base"] as Side[]) {
    const row: Row = {
      tenor: tenor.label,
      side,
      locks: 0,
      fees: 0n,
      buffer: 0n,
      hedgeCost: 0n,
      hedgedPnl: 0n,
      unhedged: 0n,
      worstUnhedged: 0n,
      lossDays: 0,
    };
    for (let i = 0; i < obs.length; i++) {
      const open = obs[i]!;
      const settle = obs.find((o) => o.t >= open.t + tenor.seconds);
      if (!settle) break;
      const q = priceLock(
        { side, notionalMinor: NOTIONAL, tenorSeconds: BigInt(tenor.seconds) },
        {
          spot: open.spot,
          volatility: realisedVol(i),
          depthMinor: 2_000_000_000_000n,
          netExposureMinor: 0n,
        },
        // The short-USDC hedge of a sell_base lock pays the carry, the long one earns it. The
        // quote is priced off what the hedge locks (decision 2026-12-04), so this keeps it at
        // the fair forward.
        {
          ...params,
          fundingPerYear: side === "sell_base" ? carry(tenor.seconds) : -carry(tenor.seconds),
        },
      );
      // EURC leg of the lock, valued in USDC at three rates: the customer's rate (what we
      // promised), the fair forward net of hedge cost (what hedging pays), and realised spot.
      const eurc = side === "sell_base" ? q.receiveMinor : q.deliverMinor;
      const sign = side === "sell_base" ? 1n : -1n; // we owe EURC when the customer sells USDC
      const hedgeRate =
        side === "sell_base"
          ? (q.forward * (WAD - q.hedgeCost)) / WAD
          : (q.forward * (WAD + q.hedgeCost)) / WAD;
      const atHedge = div(eurc * WAD, hedgeRate, "halfEven");
      const atForward = div(eurc * WAD, q.forward, "halfEven");
      const atSpot = div(eurc * WAD, settle.spot, "halfEven");
      // P&L in USDC: + we receive USDC (sell) or EURC (buy), − we pay the other leg.
      const hedged = sign * (NOTIONAL - atHedge) + q.feeMinor;
      const unhedged = sign * (NOTIONAL - atSpot) + q.feeMinor;
      row.locks++;
      row.fees += q.feeMinor;
      // Signed: what hedging costs against the fair forward (a credit would show negative).
      row.hedgeCost += sign * (atHedge - atForward);
      row.buffer += hedged - q.feeMinor;
      row.hedgedPnl += hedged;
      row.unhedged += unhedged;
      if (unhedged < row.worstUnhedged) row.worstUnhedged = unhedged;
      if (unhedged < 0n) row.lossDays++;
    }
    rows.push(row);
  }
}

const first = obs[0]!.date;
const last = obs.at(-1)!.date;
const lines = [
  "# Pricing backtest",
  "",
  `Generated by \`services/pricing/scripts/backtest.ts\` from ${obs.length} ECB EUR/USD fixings, ${first} to ${last}.`,
  "Every business day, one 10,000 USDC lock per side and tenor, quoted with the approved",
  `defaults (SOFR ${m.rateBase}, €STR ${m.rateQuote}, venue fee ${m.venueFeeBps} bps, slippage ${m.slippageAtDepthBps} bps at full depth,`,
  `k ${m.bufferK}, fee ${config.fees.defaultBps} bps) and trailing 30-day realised volatility.`,
  "",
  "- **Hedged P&L**: fee plus risk buffer, after hedge cost: what WeaveOS keeps when every lock is hedged at the fair forward.",
  "- **Unhedged P&L**: what the same book would have made or lost with no hedge, settling at the realised fixing.",
  "",
  "| Tenor | Customer | Locks | Fees | Buffer kept | Hedge cost | Hedged P&L | Unhedged P&L | Worst unhedged lock | Unhedged losing locks |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ...rows.map(
    (r) =>
      `| ${r.tenor} | ${r.side === "sell_base" ? "sells USDC" : "buys USDC"} | ${r.locks} | ${usd(r.fees)} | ${usd(r.buffer)} | ${usd(r.hedgeCost)} | ${usd(r.hedgedPnl)} | ${usd(r.unhedged)} | ${usd(r.worstUnhedged)} | ${r.lossDays} (${((r.lossDays / r.locks) * 100).toFixed(0)}%) |`,
  ),
  "",
  `Totals: hedged ${usd(rows.reduce((a, r) => a + r.hedgedPnl, 0n))}, unhedged ${usd(rows.reduce((a, r) => a + r.unhedged, 0n))}, on ${rows.reduce((a, r) => a + r.locks, 0)} locks.`,
  "",
  "Notes: reference rates are held constant (the configured values), so the fair forward ignores",
  "how SOFR and €STR moved during the year. The perp hedge's funding is assumed to track the rate",
  "gap (SOFR − €STR a year, no arbitrage), so the hedge locks the fair forward; hedge cost is the venue fee on",
  "both fills (open and close) and slippage (decision 2026-12-04). Unhedged results are shown to",
  "size the risk the hedge removes, not as a strategy.",
];
const out = new URL("docs/backtest.md", root);
writeFileSync(out, lines.join("\n") + "\n");
console.log(lines.slice(10).join("\n"));
console.log(`\nWrote ${out.pathname}`);
