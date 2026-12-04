/**
 * The hedge demo chart's data (decision 2026-12-04, "Hedge demo: simulated market"): each
 * scenario's lock P&L, hedge P&L and net, as a share of the lock's notional, from the start of
 * the lock to its settlement.
 *
 * Two sources: the committed run (lib/hedge-demo.json, written by
 * `pnpm --filter @certa/hedging hedge:scenarios`), and the sandbox's own demo locks
 * (GET /v1/sandbox/hedge/report), shown instead when a whole run of them has settled.
 */

/** Shown wherever these results are. */
export const HEDGE_DEMO_LABEL =
  "Simulated hedging market following the live EUR/USD price; edgeX/Hibachi are not on Arc testnet yet";

export interface ChartPoint {
  /** Share of the lock's life, 0 to 1. */
  x: number;
  /** % of the notional. */
  lock: number;
  hedge: number;
  net: number;
}

export interface ChartScenario {
  name: string;
  label: string;
  /** EUR against USD at settlement, bps. */
  eurMoveBps: number;
  notionalMinor: bigint;
  lockMinor: bigint;
  hedgeMinor: bigint;
  venueFeesMinor: bigint;
  fundingMinor: bigint;
  netMinor: bigint;
  pricedMinor: bigint | null;
  deviationBps: number | null;
  pass: boolean | null;
  points: ChartPoint[];
}

export interface ChartData {
  source: "committed" | "live";
  mode: string;
  generatedAt: string;
  eurUsd: string;
  priceSource: string;
  notionalMinor: bigint;
  tenorSeconds: number;
  venueFeeBps: string;
  toleranceBps: number;
  scenarios: ChartScenario[];
  allPass: boolean;
}

const KNOWN: Record<string, { label: string; kind: "move" | "shock" | "flat"; bps: number }> = {
  eur_up_10: { label: "EUR +10%", kind: "move", bps: 1_000 },
  eur_down_10: { label: "EUR −10%", kind: "move", bps: -1_000 },
  flat: { label: "EUR flat", kind: "flat", bps: 0 },
  shock_up_20: { label: "EUR +20% shock", kind: "shock", bps: 2_000 },
};
const ORDER = Object.keys(KNOWN);

const pct = (minor: bigint | number, notional: bigint) => (Number(minor) / Number(notional)) * 100;
const big = (x: unknown): bigint => (typeof x === "string" && /^-?\d+$/.test(x) ? BigInt(x) : 0n);
const bigOrNull = (x: unknown): bigint | null =>
  typeof x === "string" && /^-?\d+$/.test(x) ? BigInt(x) : null;
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === "object" ? (x as Record<string, unknown>) : {};
const str = (x: unknown, d = "") => (typeof x === "string" ? x : d);

/** The committed run (the hedge-scenarios script's JSON). */
export function fromCommitted(json: unknown): ChartData {
  const r = obj(json);
  const settings = obj(r.settings);
  const market = obj(r.market);
  const tenor = Number(settings.tenorSeconds) || 1;
  const scenarios = (Array.isArray(r.scenarios) ? r.scenarios : []).map((x): ChartScenario => {
    const s = obj(x);
    const a = obj(s.attribution);
    const n = big(a.usdcNotional) || 1n;
    const path = Array.isArray(s.path) ? s.path.map(obj) : [];
    return {
      name: str(s.name),
      label: str(s.label, str(s.name)),
      eurMoveBps: Number(s.eurMoveBps) || 0,
      notionalMinor: n,
      lockMinor: big(a.lockPnl),
      hedgeMinor: big(a.hedgePnl),
      venueFeesMinor: big(a.venueFees),
      fundingMinor: big(a.funding),
      netMinor: big(a.net),
      pricedMinor: bigOrNull(obj(a.priced).total),
      deviationBps: num(a.deviationBps),
      pass: typeof a.pass === "boolean" ? a.pass : null,
      points: path.map((p) => ({
        x: Math.min(1, Math.max(0, Number(p.t) / tenor)),
        lock: pct(big(p.lockPnl), n),
        hedge: pct(big(p.hedgePnl), n),
        net: pct(big(p.net), n),
      })),
    };
  });
  return {
    source: "committed",
    mode: str(r.mode, "memory"),
    generatedAt: str(r.generatedAt),
    eurUsd: str(market.eurUsd),
    priceSource: str(market.source),
    notionalMinor: big(settings.usdcNotional),
    tenorSeconds: tenor,
    venueFeeBps: str(settings.venueFeeBps, "2"),
    toleranceBps: Number(settings.toleranceBpsOfNotional) || 5,
    scenarios,
    allPass: r.allPass === true,
  };
}

const STEPS = 12;
const rate = (s: unknown) => {
  const v = Number(str(s));
  return Number.isFinite(v) && v > 0 ? v : null;
};

/**
 * The sandbox's demo locks (GET /v1/sandbox/hedge/report): the newest run whose locks have all
 * settled, or null when there is none. The report has no path, so each lock is marked along a
 * straight EUR move from its hedge's entry to its settlement (at once, early, for the shock).
 */
export function fromLive(json: unknown, now = new Date()): ChartData | null {
  const locks = (Array.isArray(obj(json).locks) ? (obj(json).locks as unknown[]) : []).map(obj);
  const runs = new Map<string, Record<string, unknown>[]>();
  for (const l of locks) {
    const m = /^hedge-demo:([a-z0-9_]+):(.+)$/.exec(str(l.reference));
    if (!m || !KNOWN[m[1]!]) continue;
    runs.set(m[2]!, [...(runs.get(m[2]!) ?? []), { ...l, scenario: m[1] }]);
  }
  const run = [...runs.entries()]
    .filter(([, ls]) => ls.every((l) => l.basis === "settled"))
    .sort(([a], [b]) => (a < b ? 1 : -1))[0];
  if (!run) return null;
  const scenarios = run[1]
    .map((l): ChartScenario | null => {
      const k = KNOWN[str(l.scenario)]!;
      const n = big(l.usdcNotional);
      const e = Number(big(l.eurcAmount));
      const entry = rate(l.entryRate);
      const m0 = rate(l.entryMid) ?? entry;
      const m1 = rate(l.markMid);
      if (n <= 0n || !entry || !m0 || !m1) return null;
      const N = Number(n);
      const fee = Number(big(l.fee));
      const fees = Number(big(l.venueFees));
      const move = m0 / m1 - 1;
      const points: ChartPoint[] = [];
      for (let i = 0; i < STEPS; i++) {
        const share = k.kind === "flat" ? 0 : k.kind === "shock" ? (i >= 3 ? 1 : 0) : i / STEPS;
        const m = m0 / (1 + move * share);
        const lock = N - e / m;
        const hedge = (N * (entry - m)) / m;
        points.push({
          x: i / STEPS,
          lock: pct(lock, n),
          hedge: pct(hedge, n),
          net: pct(fee + lock + hedge + fees / 2, n),
        });
      }
      points.push({
        x: 1,
        lock: pct(big(l.lockPnl), n),
        hedge: pct(big(l.hedgePnl), n),
        net: pct(big(l.net), n),
      });
      return {
        name: str(l.scenario),
        label: k.label,
        eurMoveBps: Math.round(move * 10_000),
        notionalMinor: n,
        lockMinor: big(l.lockPnl),
        hedgeMinor: big(l.hedgePnl),
        venueFeesMinor: big(l.venueFees),
        fundingMinor: big(l.funding),
        netMinor: big(l.net),
        pricedMinor: bigOrNull(obj(l.pricedMargin).total),
        deviationBps: num(l.deviationBps),
        pass: typeof l.pass === "boolean" ? l.pass : null,
        points,
      };
    })
    .filter((s): s is ChartScenario => s !== null)
    .sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
  if (scenarios.length === 0) return null;
  const first = run[1][0]!;
  const opened = Date.parse(str(first.openedAt));
  const closed = Date.parse(str(first.closedAt));
  return {
    source: "live",
    mode: "api",
    generatedAt: Number.isFinite(closed) ? new Date(closed).toISOString() : now.toISOString(),
    eurUsd: "",
    priceSource: "",
    notionalMinor: scenarios[0]!.notionalMinor,
    tenorSeconds:
      Number.isFinite(opened) && Number.isFinite(closed) ? Math.round((closed - opened) / 1000) : 0,
    venueFeeBps: "",
    toleranceBps: Number(obj(json).toleranceBps) || 5,
    scenarios,
    allPass: scenarios.every((s) => s.pass === true),
  };
}

/** USDC minor units as USDC, signed, with `dp` decimals. */
export function usdc(minor: bigint, dp = 4): string {
  const neg = minor < 0n;
  const a = neg ? -minor : minor;
  const unit = 10n ** BigInt(6 - dp);
  const r = (a + unit / 2n) / unit;
  const s = 10n ** BigInt(dp);
  const txt = `${r / s}.${(r % s).toString().padStart(dp, "0")}`;
  return neg && r !== 0n ? `−${txt}` : txt;
}

/** A signed percentage, e.g. "+10.0%" or "−0.31%". */
export function signedPct(v: number, dp = 2): string {
  const s = Math.abs(v).toFixed(dp);
  if (Number(s) === 0) return `${(0).toFixed(dp)}%`;
  return `${v < 0 ? "−" : "+"}${s}%`;
}

/** A nice symmetric bound for the y axis (in %), at least `min`. */
export function yBound(scenarios: ChartScenario[], min = 1): number {
  const m = Math.max(
    min,
    ...scenarios.flatMap((s) => s.points.flatMap((p) => [p.lock, p.hedge, p.net].map(Math.abs))),
  );
  const steps = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
  return steps.find((x) => x >= m) ?? Math.ceil(m / 50) * 50;
}

/** SVG polyline points for one series in a box `w` × `h`, y from −bound to +bound. */
export function polyline(
  points: ChartPoint[],
  series: "lock" | "hedge" | "net",
  w: number,
  h: number,
  bound: number,
): string {
  return points
    .map((p) => {
      const x = p.x * w;
      const y = h / 2 - (p[series] / bound) * (h / 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether the page should ask the sandbox for its latest run. Only when an API URL was set for
 * the build and the browser can reach it: not plain http from an https page (blocked as mixed
 * content), not a loopback API from a page served elsewhere. A request that cannot succeed would
 * only put a network error in the console; the committed run shows instead.
 */
export function shouldFetchLive(
  apiUrl: string,
  page: { protocol: string; hostname: string },
  configured: boolean,
): boolean {
  if (!configured) return false;
  let api: URL;
  try {
    api = new URL(apiUrl);
  } catch {
    return false;
  }
  if (api.protocol !== "https:" && api.protocol !== "http:") return false;
  if (page.protocol === "https:" && api.protocol === "http:") return false;
  return !LOOPBACK.has(api.hostname) || LOOPBACK.has(page.hostname);
}
