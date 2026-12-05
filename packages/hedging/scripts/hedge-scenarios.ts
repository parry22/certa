/**
 * The hedge demo (owner's metric "The hedge visibly works"; decision 2026-12-04, "Hedge demo:
 * simulated market"): four EUR scenarios (+10%, −10%, flat, a 20% shock), each lock carried to
 * settlement, its net result compared with the margin its quote priced in. Writes the report as
 * JSON (the docs chart reads it) and exits 1 unless every scenario lands within ±0.05% of the
 * notional.
 *
 * Two modes:
 *
 *   memory (default; CI): the real quote engine and hedger on the simulated market and venue,
 *   on a simulated clock. No chain, no database, no network unless --live.
 *
 *     pnpm --filter @certa/hedging hedge:scenarios [--live | --eurusd 1.08]
 *       [--notional 3] [--tenor 86400] [--fee-bps 2] [--funding-bps <the SOFR − €STR gap>] [--out FILE]
 *
 *   api: a stack running the simulated market (CERTA_ADAPTER_PRICE_FEED=sim and
 *   CERTA_ADAPTER_FX_VENUE=sim, HEDGE_MIN_NOTIONAL_MINOR at most the notional): a local one, or
 *   the hosted sandbox. Per scenario it quotes and locks (managed execution, reference
 *   `hedge-demo:<scenario>:<run>`), waits for the hedge, moves the market, time travels the lock
 *   to maturity, settles it, waits for the hedge to close, and reads the lock's report.
 *
 *     CERTA_SANDBOX_KEY=sk_test_… SANDBOX_OPS_TOKEN=… \
 *       pnpm --filter @certa/hedging hedge:scenarios --api http://127.0.0.1:4000 [--notional 1]
 *
 *   The key and the operator token are read from the environment only (never flags, which other
 *   users of the machine can see), and never printed. One faucet grant (15 test USDC, once a
 *   day) covers the four 1 USDC locks.
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { EUR_USD_SOURCES, decimalToWad, fetchEurUsd } from "@certa/adapters";
import {
  DEMO_SCENARIOS,
  apiEntryLeg,
  apiLock,
  apiOutcome,
  demoReport,
  markAt,
  reportJson,
  runMemoryScenarios,
  type ApiLockHedge,
  type DemoReport,
  type DemoScenario,
  type PathPoint,
  type ScenarioOutcome,
} from "../src/index.js";
import { engineQuote } from "./demo-quote.js";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(here, "../../../sites/docs/lib/hedge-demo.json");

const { values: args } = parseArgs({
  options: {
    api: { type: "string" },
    live: { type: "boolean", default: false },
    eurusd: { type: "string" },
    notional: { type: "string" },
    tenor: { type: "string" },
    "fee-bps": { type: "string", default: "2" },
    "funding-bps": { type: "string" },
    ramp: { type: "string", default: "45" },
    out: { type: "string", default: DEFAULT_OUT },
    only: { type: "string" },
  },
});

const USDC = 1_000_000n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usdc = (s: string) => {
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`--notional: a USDC amount, not "${s}"`);
  const [w, f = ""] = s.split(".");
  return BigInt(w!) * USDC + BigInt(f.padEnd(6, "0"));
};
const scenarios: readonly DemoScenario[] = args.only
  ? DEMO_SCENARIOS.filter((s) => args.only!.split(",").includes(s.name))
  : DEMO_SCENARIOS;

async function memory(): Promise<DemoReport> {
  const { eurUsd, source } = args.live
    ? await fetchEurUsd(fetch, EUR_USD_SOURCES)
    : { eurUsd: decimalToWad(args.eurusd ?? "1.08"), source: "fixed" };
  return runMemoryScenarios({
    quote: engineQuote,
    eurUsd,
    source,
    usdcNotional: usdc(args.notional ?? "3"),
    tenorSeconds: Number(args.tenor ?? 86_400),
    venue: {
      feeBps: BigInt(args["fee-bps"]!),
      // Default: the sim venue's own, the configured rate gap.
      ...(args["funding-bps"] !== undefined ? { fundingBps: Number(args["funding-bps"]) } : {}),
    },
    scenarios,
  });
}

// --- api mode ------------------------------------------------------------------------------

class Api {
  constructor(
    private readonly base: string,
    private readonly key: string,
    private readonly ops: string,
  ) {}

  async call<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    as: "key" | "ops" | "none" = "key",
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (as !== "none") headers.authorization = `Bearer ${as === "key" ? this.key : this.ops}`;
    if (method === "POST") {
      headers["content-type"] = "application/json";
      headers["idempotency-key"] = crypto.randomUUID();
    }
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
  }

  async ok<T>(method: "GET" | "POST", path: string, body?: unknown, as?: "key" | "ops" | "none") {
    const r = await this.call<T>(method, path, body, as);
    if (r.status >= 300) {
      const e = r.body as { code?: string; message?: string } | undefined;
      throw new Error(`${method} ${path}: ${r.status} ${e?.code ?? ""} ${e?.message ?? ""}`);
    }
    return r.body;
  }
}

async function until<T>(what: string, f: () => Promise<T | null>, timeoutMs = 10 * 60_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await f();
    if (v !== null) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(5_000);
  }
}

interface MarketView {
  rateScaled: string;
  shiftBps: number;
  liveEurUsd: string;
  source: string;
  venue: { feeBps: number; fundingBps: number };
}

async function apiRun(base: string): Promise<DemoReport> {
  const key = process.env.CERTA_SANDBOX_KEY ?? "";
  const ops = process.env.SANDBOX_OPS_TOKEN ?? process.env.ADMIN_API_TOKEN ?? "";
  if (!key.startsWith("sk_test_")) throw new Error("Set CERTA_SANDBOX_KEY to an sk_test_ key.");
  if (!ops) throw new Error("Set SANDBOX_OPS_TOKEN (or ADMIN_API_TOKEN) to move the market.");
  const api = new Api(base.replace(/\/$/, ""), key, ops);
  const notional = usdc(args.notional ?? "1");
  const tenorSeconds = Number(args.tenor ?? 3_600);
  const rampSeconds = Number(args.ramp);
  const run = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
  const market = () => api.ok<MarketView>("GET", "/v1/sandbox/market", undefined, "none");
  const setMarket = (body: Record<string, unknown>) =>
    api.ok<MarketView>("POST", "/v1/sandbox/market", { actor: "hedge-scenarios", ...body }, "ops");
  const report = (lockId: string) =>
    api
      .ok<{ locks: ApiLockHedge[] }>(
        "GET",
        `/v1/sandbox/hedge/report?lock=${lockId}`,
        undefined,
        "none",
      )
      .then((r) => r.locks[0]!);

  await setMarket({ kind: "clear" });
  const start = await market();
  console.log(`market: EUR/USD ${start.liveEurUsd} (${start.source})`);

  // One customer with a WeaveOS-held sandbox wallet, checked, and one faucet grant.
  const customer = await api.ok<{ id: string }>("POST", "/v1/customers", {
    name: `Hedge demo ${run}`,
    country: "DE",
    managedWallet: true,
  });
  await api.ok("POST", `/v1/customers/${customer.id}/kyb`, {
    company: `Hedge demo ${run}`,
    country: "DE",
  });
  await until("KYB", async () => {
    const c = await api.ok<{ kybStatus: string }>("GET", `/v1/customers/${customer.id}`);
    if (c.kybStatus === "rejected") throw new Error("KYB rejected");
    return c.kybStatus === "approved" ? c : null;
  });
  const grant = await api.call("POST", "/v1/sandbox/faucet", { customerId: customer.id });
  if (grant.status >= 300) console.log(`faucet: ${grant.status} (using the wallet's balance)`);

  const out: ScenarioOutcome[] = [];
  for (const s of scenarios) {
    console.log(`\n== ${s.label}`);
    await setMarket({ kind: "clear" });
    // After a scenario the on-chain feeds lag the cleared market until the keeper pushes (a
    // minute at most): LockManager refuses a quote far off its oracle meanwhile. Quote again.
    const lock = await until(
      "a lock",
      async () => {
        const q = await api.call<{ id: string }>("POST", "/v1/quotes", {
          pair: "USDC/EURC",
          side: "sell_base",
          usdcNotional: notional.toString(),
          tenorSeconds,
          customerId: customer.id,
        });
        if (q.status !== 201) return null;
        const l = await api.call<{ id: string }>("POST", "/v1/locks", {
          quoteId: q.body.id,
          execution: "managed",
          reference: `hedge-demo:${s.name}:${run}`,
        });
        if (l.status >= 300) {
          console.log(`  lock refused (${l.status}); retrying`);
          return null;
        }
        return l.body;
      },
      5 * 60_000,
    );
    await until("the lock on-chain", async () => {
      const l = await api.ok<{ status: string }>("GET", `/v1/locks/${lock.id}`);
      return l.status === "active" ? l : null;
    });
    const opened = await until("the hedge", async () => {
      const r = await report(lock.id);
      return r.entryRate !== null ? r : null;
    });
    console.log(`  hedged at ${opened.entryRate}`);
    const attributed = apiLock(opened);
    const entry = apiEntryLeg(opened);
    const t0 = Date.parse(opened.openedAt!);
    const path: PathPoint[] = [];
    const sample = async () => {
      const m = await market();
      path.push(
        markAt(attributed, entry, BigInt(m.rateScaled), {
          t: Math.round((Date.now() - t0) / 1000),
          eurMoveBps: m.shiftBps,
        }),
      );
    };
    await sample();

    if (s.kind !== "flat") {
      await setMarket({
        kind: s.kind,
        eurMoveBps: s.eurMoveBps,
        ...(s.kind === "move" ? { rampSeconds } : {}),
        ttlSeconds: 1_800,
      });
    }
    const sampleFor = s.kind === "move" ? rampSeconds + 5 : 20;
    for (let k = 0; k < Math.ceil(sampleFor / 5); k++) {
      await sleep(5_000);
      await sample();
    }

    await api.ok("POST", `/v1/sandbox/locks/${lock.id}/advance`, { to: "maturity" });
    await api.ok("POST", `/v1/locks/${lock.id}/settle`, { execution: "managed" });
    await until("settlement", async () => {
      const l = await api.ok<{ status: string }>("GET", `/v1/locks/${lock.id}`);
      return l.status === "settled" ? l : null;
    });
    const settled = await until("the hedge to close", async () => {
      const r = await report(lock.id);
      return r.basis === "settled" ? r : null;
    });
    const o = apiOutcome(s, settled, path, tenorSeconds);
    out.push(o);
    console.log(
      `  net ${o.attribution.net} vs priced ${o.attribution.priced?.total ?? "?"}: ` +
        `${o.attribution.deviationBps} bps, ${o.attribution.pass ? "PASS" : "FAIL"}`,
    );
  }
  await setMarket({ kind: "clear" });

  return demoReport("api", out, {
    eurUsd: decimalToWad(start.liveEurUsd),
    source: start.source,
    usdcNotional: notional,
    side: "sell_base",
    tenorSeconds,
    venueFeeBps: BigInt(start.venue.feeBps),
    venueFundingBps: start.venue.fundingBps,
    api: base,
    now: () => new Date(),
  });
}

const report = args.api ? await apiRun(args.api) : await memory();
writeFileSync(args.out!, reportJson(report));
console.log(`\n${report.label}\n`);
console.log("scenario        lock P&L   hedge P&L   net        priced     deviation  result");
for (const s of report.scenarios) {
  const a = s.attribution;
  const cell = (x: bigint | null | undefined) => String(x ?? "-").padStart(10);
  console.log(
    `${s.name.padEnd(14)} ${cell(a.lockPnl)} ${cell(a.hedgePnl)} ${cell(a.net)} ${cell(
      a.priced?.total,
    )} ${`${a.deviationBps} bps`.padStart(10)}  ${a.pass ? "PASS" : "FAIL"}`,
  );
}
console.log(`\nwrote ${args.out}: ${report.allPass ? "PASS" : "FAIL"}`);
process.exit(report.allPass ? 0 : 1);
