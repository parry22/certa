/**
 * The sandbox's simulated hedging market (decision 2026-12-04, "Hedge demo: simulated market"):
 * read it, move it, and report each lock's hedge against the margin its quote priced in.
 *
 * The market is shared by every sandbox user (the on-chain stand-in feeds are global), so only
 * operators may change it: `Authorization: Bearer` with ADMIN_API_TOKEN or SANDBOX_OPS_TOKEN,
 * never an API key. Every change expires (15 minutes by default, an hour at most) and is kept
 * with who made it. Reads are public.
 */
import { timingSafeEqual } from "node:crypto";
import type { SimMarket, MarketSnapshot } from "@certa/adapters";
import {
  OverlayError,
  SIM_MARKET_LABEL,
  type MarketChange,
  type OverlayKind,
} from "@certa/adapters";
import {
  TOLERANCE_BPS,
  demoHedgeReports,
  lockHedgeReport,
  type LockHedgeReport,
  type ReportDeps,
} from "@certa/hedging";
import { safeError, sandboxToolsAllowed } from "@certa/platform";
import { ApiError, notFound } from "./errors.js";
import type { V1Router } from "./router.js";

export interface SandboxMarketDeps {
  env: string;
  /** The simulated market, when the sandbox runs on it (CERTA_ADAPTER_PRICE_FEED=sim). */
  market: SimMarket | null;
  /** The simulated venue's settings, as the hedger runs it (CERTA_SIM_VENUE_*). */
  venue: { name: string; feeBps: number; fundingBps: number };
  /** Who may change the market: ADMIN_API_TOKEN and SANDBOX_OPS_TOKEN (either may be unset). */
  tokens: { admin?: string | undefined; ops?: string | undefined };
}

/** An 18-decimal integer as a decimal string with at most `dp` places. */
export function decimal(x: bigint, dp = 8): string {
  const unit = 10n ** BigInt(18 - dp);
  const r = (x + unit / 2n) / unit;
  const s = 10n ** BigInt(dp);
  const frac = (r % s).toString().padStart(dp, "0").replace(/0+$/, "");
  return frac ? `${r / s}.${frac}` : `${r / s}`;
}

const iso = (ms: number) => new Date(ms).toISOString();

function marketView(s: MarketSnapshot, venue: SandboxMarketDeps["venue"], history: MarketChange[]) {
  const eurUsdNow = (s.health.eurUsd * BigInt(10_000 + s.shiftBps)) / 10_000n;
  return {
    label: SIM_MARKET_LABEL,
    pair: "USDC/EURC",
    rate: decimal(s.rate),
    rateScaled: s.rate.toString(),
    eurUsd: decimal(eurUsdNow, 6),
    liveEurUsd: decimal(s.health.eurUsd, 6),
    source: s.health.source,
    sourceStatus: s.health.status,
    fetchedAt: s.health.fetchedAt === null ? null : iso(s.health.fetchedAt),
    shiftBps: s.shiftBps,
    stale: s.stale,
    updatedAt: iso(s.updatedAt),
    overlay: s.overlay
      ? {
          kind: s.overlay.kind,
          eurMoveBps: s.overlay.eurMoveBps,
          rampSeconds: Math.round(s.overlay.rampMs / 1000),
          setAt: iso(s.overlay.setAt),
          expiresAt: iso(s.overlay.expiresAt),
          setBy: s.overlay.setBy,
        }
      : null,
    venue,
    history: history.map((h) => ({
      at: iso(h.at),
      by: h.by,
      action: h.action,
      kind: h.overlay?.kind ?? null,
      eurMoveBps: h.overlay?.eurMoveBps ?? null,
    })),
  };
}

function same(given: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Which operator token the request carries ("admin" or "sandbox-ops"), or a refusal. */
export function operatorOf(
  authorization: string | string[] | undefined,
  tokens: SandboxMarketDeps["tokens"],
): "admin" | "sandbox-ops" {
  if (!tokens.admin && !tokens.ops) {
    throw new ApiError(
      503,
      "UNAVAILABLE",
      "Changing the simulated market is off: set ADMIN_API_TOKEN or SANDBOX_OPS_TOKEN.",
    );
  }
  const raw = Array.isArray(authorization) ? authorization[0] : authorization;
  const bearer = raw?.replace(/^Bearer\s+/i, "") ?? "";
  if (!bearer) {
    throw new ApiError(
      401,
      "UNAUTHORIZED",
      "Send the sandbox operator token: Authorization: Bearer <ADMIN_API_TOKEN or SANDBOX_OPS_TOKEN>.",
    );
  }
  if (same(bearer, tokens.admin)) return "admin";
  if (same(bearer, tokens.ops)) return "sandbox-ops";
  throw new ApiError(
    401,
    "UNAUTHORIZED",
    "That is not a sandbox operator token. API keys cannot change the shared market.",
  );
}

/** A report as the API shows it: rates as decimals, amounts as strings. */
function reportView(r: LockHedgeReport) {
  const s = (x: bigint | null) => (x === null ? null : x.toString());
  const d = (x: bigint | null) => (x === null ? null : decimal(x));
  return {
    lockId: r.lockId,
    onchainId: r.onchainId,
    reference: r.reference,
    status: r.status,
    side: r.side,
    usdcNotional: r.usdcNotional.toString(),
    eurcAmount: r.eurcAmount.toString(),
    rate: decimal(r.rate, 18),
    quote: r.quote,
    openedAt: r.openedAt?.toISOString() ?? null,
    closedAt: r.closedAt?.toISOString() ?? null,
    entryRate: d(r.entryRate),
    entryMid: d(r.entryMid),
    exitRate: d(r.exitRate),
    markMid: decimal(r.markMid),
    basis: r.basis,
    fee: r.fee.toString(),
    lockPnl: r.lockPnl.toString(),
    hedgePnl: r.hedgePnl.toString(),
    venueFees: r.venueFees.toString(),
    funding: r.funding.toString(),
    net: r.net.toString(),
    pricedMargin: r.priced
      ? {
          fee: r.priced.fee.toString(),
          spread: r.priced.spread.toString(),
          hedgeCost: r.priced.hedgeCost.toString(),
          total: r.priced.total.toString(),
        }
      : null,
    deviation: s(r.deviation),
    deviationBps: r.deviationBps,
    tolerance: r.toleranceMinor.toString(),
    pass: r.basis === "settled" ? r.pass : null,
  };
}

export function registerSandboxMarket(r: V1Router, d: SandboxMarketDeps): void {
  const allowed = sandboxToolsAllowed(d.env);
  const notHere = () =>
    new ApiError(
      422,
      "NOT_AVAILABLE_IN_MODE",
      "The simulated hedging market is a sandbox tool; it is not available here.",
    );
  const noMarket = () =>
    new ApiError(
      422,
      "NOT_AVAILABLE_IN_MODE",
      "This sandbox runs on scripted mock prices, not the simulated market (CERTA_ADAPTER_PRICE_FEED=sim and CERTA_ADAPTER_FX_VENUE=sim).",
    );
  const market = (): SimMarket => {
    if (!allowed) throw notHere();
    if (!d.market) throw noMarket();
    return d.market;
  };
  const view = async (m: SimMarket, s?: MarketSnapshot) =>
    marketView(s ?? (await m.snapshot()), d.venue, await m.state.history(10));

  r.op("getSandboxMarket", { kind: "public" }, async () => {
    const m = market();
    return { status: 200, body: await view(m) };
  });

  r.op<{
    kind: OverlayKind | "clear";
    eurMoveBps?: number;
    rampSeconds?: number;
    ttlSeconds?: number;
    actor: string;
  }>(
    "setSandboxMarket",
    { kind: "public" },
    async (c) => {
      const m = market();
      const via = operatorOf(c.headers.authorization, d.tokens);
      const setBy = `${c.body.actor} (${via} token)`;
      let s: MarketSnapshot;
      try {
        s =
          c.body.kind === "clear"
            ? await m.clearOverlay(setBy)
            : await m.setOverlay({
                kind: c.body.kind,
                setBy,
                ...(c.body.eurMoveBps !== undefined ? { eurMoveBps: c.body.eurMoveBps } : {}),
                ...(c.body.rampSeconds !== undefined ? { rampSeconds: c.body.rampSeconds } : {}),
                ...(c.body.ttlSeconds !== undefined ? { ttlSeconds: c.body.ttlSeconds } : {}),
              });
      } catch (e) {
        if (e instanceof OverlayError) throw new ApiError(400, "INVALID_REQUEST", e.message);
        throw e;
      }
      c.req.log.warn(
        { setBy, kind: c.body.kind, eurMoveBps: c.body.eurMoveBps ?? null },
        "sandbox market changed",
      );
      return { status: 200, body: await view(m, s) };
    },
    // Redis, not the database: nothing to hold a transaction open for.
    { transaction: false },
  );

  r.op<unknown, Record<string, string>, { limit?: number }>(
    "getSandboxHedge",
    { kind: "public" },
    async (c) => {
      const m = market();
      const limit = c.query.limit ?? 20;
      const [orders, positions] = await Promise.all([
        c.db.hedgeOrder.findMany({ orderBy: { createdAt: "desc" }, take: limit }),
        c.db.hedgePosition.findMany({
          orderBy: { takenAt: "desc" },
          distinct: ["venue", "pair"],
          take: 10,
        }),
      ]);
      const big = (x: { toFixed(): string }) => BigInt(x.toFixed());
      return {
        status: 200,
        body: {
          label: SIM_MARKET_LABEL,
          market: await view(m),
          positions: positions.map((p) => ({
            venue: p.venue,
            pair: p.pair,
            size: p.sizeMinor.toFixed(),
            entryRate: p.entryRate ? decimal(big(p.entryRate)) : null,
            margin: p.margin.toFixed(),
            equity: p.equity.toFixed(),
            takenAt: p.takenAt.toISOString(),
          })),
          orders: orders.map((o) => {
            const mid = (o.reason as { mid?: unknown } | null)?.mid;
            return {
              id: o.id,
              venue: o.venue,
              side: o.side,
              size: o.size.toFixed(),
              filled: o.filled.toFixed(),
              avgRate: o.avgRate ? decimal(big(o.avgRate)) : null,
              mid: typeof mid === "string" && /^\d+$/.test(mid) ? decimal(BigInt(mid)) : null,
              fee: o.fee.toFixed(),
              status: o.status,
              createdAt: o.createdAt.toISOString(),
            };
          }),
        },
      };
    },
  );

  r.op<unknown, Record<string, string>, { lock?: string; limit?: number }>(
    "getSandboxHedgeReport",
    { kind: "public" },
    async (c) => {
      const m = market();
      const deps: ReportDeps = {
        markMid: async () => (await m.snapshot({ ignoreStale: true })).rate,
        fundingBps: d.venue.fundingBps,
        now: () => c.now,
      };
      let reports: LockHedgeReport[];
      try {
        if (c.query.lock) {
          const one = await lockHedgeReport(c.db, c.query.lock, deps);
          if (!one) throw notFound("lock");
          reports = [one];
        } else {
          reports = await demoHedgeReports(c.db, c.query.limit ?? 8, deps);
        }
      } catch (e) {
        if (e instanceof ApiError) throw e;
        c.req.log.error({ error: safeError(e) }, "hedge report failed");
        throw e;
      }
      const views = reports.map(reportView);
      return {
        status: 200,
        body: {
          label: SIM_MARKET_LABEL,
          toleranceBps: Number(TOLERANCE_BPS),
          locks: views,
          summary: {
            count: views.length,
            passed: views.filter((v) => v.pass === true).length,
            failed: views.filter((v) => v.pass === false).length,
            open: views.filter((v) => v.pass === null).length,
          },
        },
      };
    },
  );
}
