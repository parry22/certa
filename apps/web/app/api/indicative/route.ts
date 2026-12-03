import { parseRate, type Rate } from "@certa/money";
import {
  amountBucket,
  MAX_DAYS,
  MIN_DAYS,
  parseDays,
  parseUsdc,
  quoteIndicative,
  type IndicativeSource,
} from "../../../lib/indicative";
import { eurcPerUsdc, latest } from "../../../lib/market";
import { siteTerms } from "../../../lib/terms";

/**
 * Indicative rate for the site's calculators (decision W4). Calls the sandbox
 * `GET /v1/rates` with a site-only key (CERTA_SITE_API_KEY, never sent to the browser),
 * 1.5 s timeout, cached 60 s per (amount bucket, tenor). When the API is not configured,
 * slow or failing, it answers with the ECB reference spot, labelled as such.
 *
 * The tenor is given either in seconds or as whole days ahead (the home calculator, 1–365).
 * Days are not bucketed: a rate is shown beside its maturity date, so each day keeps its own
 * cache entry (at most 365 per amount bucket).
 *
 *   GET /api/indicative?amount=25000&tenorSeconds=2592000
 *   GET /api/indicative?amount=25000&days=45
 */

const TIMEOUT_MS = 1_500;
const TTL_MS = 60_000;
/** A failed upstream call is remembered briefly, so a down API does not add 1.5 s per view. */
const FAILURE_TTL_MS = 15_000;
/** 20 amount buckets (5,000 USDC up to the 100,000 maximum) × 365 days, with room for hours. */
const MAX_CACHE_ENTRIES = 8_000;

interface CacheEntry {
  rate: Rate | null;
  until: number;
}
const cache = new Map<string, CacheEntry>();

function apiUrl(): string {
  return (process.env.CERTA_API_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
}

async function upstreamRate(bucketMinor: bigint, tenorSeconds: number): Promise<Rate | null> {
  const key = process.env.CERTA_SITE_API_KEY;
  if (!key) return null;
  const cacheKey = `${bucketMinor}:${tenorSeconds}`;
  const now = Date.now();
  const hit = cache.get(cacheKey);
  if (hit && hit.until > now) return hit.rate;

  let rate: Rate | null = null;
  try {
    const q = new URLSearchParams({
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: bucketMinor.toString(),
      tenorSeconds: String(tenorSeconds),
    });
    const res = await fetch(`${apiUrl()}/v1/rates?${q.toString()}`, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (res.ok) {
      const body = (await res.json()) as { rates?: { tenorSeconds?: number; rate?: string }[] };
      const row = body.rates?.find((r) => r.tenorSeconds === tenorSeconds) ?? body.rates?.[0];
      if (row?.rate) rate = parseRate(row.rate, "USDC", "EURC");
    }
  } catch {
    rate = null; // timeout, network error or malformed body: fall back
  }
  cache.set(cacheKey, { rate, until: now + (rate ? TTL_MS : FAILURE_TTL_MS) });
  if (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  return rate;
}

function bad(message: string): Response {
  return Response.json({ code: "BAD_REQUEST", message }, { status: 400 });
}

export async function GET(request: Request): Promise<Response> {
  const terms = siteTerms();
  const params = new URL(request.url).searchParams;
  const amount = parseUsdc(params.get("amount") ?? "");
  if (!amount) return bad("amount must be a positive USDC amount");
  if (amount.minor > BigInt(terms.maxPerLockUsdcMinor)) {
    return bad("amount is above the per-lock maximum");
  }
  const daysParam = params.get("days");
  const secondsParam = params.get("tenorSeconds");
  if (daysParam !== null && secondsParam !== null) {
    return bad("give either days or tenorSeconds, not both");
  }
  let tenorSeconds: number;
  if (daysParam !== null) {
    const days = parseDays(daysParam);
    if (days === null) return bad(`days must be a whole number from ${MIN_DAYS} to ${MAX_DAYS}`);
    tenorSeconds = days * 86_400;
  } else {
    tenorSeconds = Number(secondsParam);
  }
  if (
    !Number.isInteger(tenorSeconds) ||
    tenorSeconds < terms.minTenorSeconds ||
    tenorSeconds > terms.maxTenorSeconds
  ) {
    return bad(
      `tenorSeconds must be a whole number from ${terms.minTenorSeconds} to ${terms.maxTenorSeconds}`,
    );
  }

  const live = await upstreamRate(amountBucket(amount), tenorSeconds);
  const source: IndicativeSource = live ? "api" : "ecb";
  const rate = live ?? eurcPerUsdc(latest().usdPerEur);
  const body = quoteIndicative({ amount, rate, tenorSeconds, nowMs: Date.now(), terms, source });
  return Response.json(body, {
    headers: { "cache-control": source === "api" ? "private, max-age=60" : "no-store" },
  });
}
