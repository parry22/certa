import snapshot from "../../../data/eurusd-ecb.json";
import {
  COINBASE,
  DEFAULT_RANGE,
  parseCandles,
  parseTicker,
  rangeOf,
  withTick,
  type MarketSeries,
  type PricePoint,
  type RangeSpec,
} from "../../../lib/live-market";

/**
 * Prices for the home page's live hedge chart, from Coinbase's public EURC/USDC market data
 * (no key). The server fetches and caches, so visitors' browsers never call Coinbase and a
 * busy page makes at most one upstream call per range a minute, and one ticker call every
 * few seconds.
 *
 *   GET /api/market?range=24h   candles for the window (1h, 24h, 7d, 30d) and the last trade
 *   GET /api/market?live=1      the last trade only, for the chart's ticking head
 *
 * When Coinbase does not answer, the range answer falls back to the last 30 ECB daily
 * reference rates, labelled as such and not live.
 */

const TIMEOUT_MS = 2_500;
const CANDLES_TTL_MS = 60_000;
const TICKER_TTL_MS = 4_000;
const FAILURE_TTL_MS = 10_000;

const cache = new Map<string, { value: unknown; until: number }>();

async function cached<T>(key: string, ttl: number, load: () => Promise<T | null>) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.value as T | null;
  let value: T | null;
  try {
    value = await load();
  } catch {
    value = null; // timeout, network error or malformed body
  }
  cache.set(key, { value, until: now + (value ? ttl : FAILURE_TTL_MS) });
  return value;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "weaveos-site" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const ticker = () =>
  cached("ticker", TICKER_TTL_MS, async () => parseTicker(await getJson(COINBASE.ticker)));

const candles = (r: RangeSpec) =>
  cached(`candles:${r.key}`, CANDLES_TTL_MS, async () => {
    const points = parseCandles(await getJson(COINBASE.candles(r.granularity)), r.spanMs);
    return points.length >= 2 ? points : null;
  });

/** The last 30 ECB reference rates (USD per EUR, read as USDC per EURC), noon UTC each day. */
function ecbFallback(): MarketSeries {
  const points: PricePoint[] = snapshot.observations
    .slice(-30)
    .map((o) => ({ t: Date.parse(`${o.date}T12:00:00Z`), price: o.usdPerEur }));
  return {
    range: "30d",
    source: "ECB reference rates (daily)",
    sourceUrl: snapshot.sourceUrl,
    live: false,
    points,
  };
}

const headers = (maxAge: number) => ({
  "cache-control": `public, max-age=0, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 6}`,
});

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;

  if (params.get("live") === "1") {
    const tick = await ticker();
    if (!tick) return Response.json({ tick: null }, { status: 503, headers: headers(5) });
    return Response.json({ tick }, { headers: headers(4) });
  }

  const range = rangeOf(params.get("range") ?? DEFAULT_RANGE);
  if (!range) {
    return Response.json(
      { code: "BAD_REQUEST", message: "range must be one of 1h, 24h, 7d, 30d" },
      { status: 400 },
    );
  }
  const [points, tick] = await Promise.all([candles(range), ticker()]);
  if (!points) return Response.json(ecbFallback(), { headers: headers(30) });
  const body: MarketSeries = {
    range: range.key,
    source: COINBASE.name,
    sourceUrl: COINBASE.url,
    live: true,
    points: tick ? withTick(points, tick, range.spanMs) : points,
  };
  return Response.json(body, { headers: headers(range.key === "1h" ? 10 : 30) });
}
