/**
 * The simulated hedging market (decision 2026-12-04, "Hedge demo: simulated market").
 *
 * edgeX and Hibachi are not on Arc testnet, so the sandbox hedges at a simulated venue whose
 * price follows the live EUR/USD price from a free public source (Coinbase's spot price, with
 * the ECB reference rate through Frankfurter as the fallback). On top of it, a market overlay
 * moves EUR by a number of basis points (ramped or at once) or freezes the price as stale. The
 * overlay and the last live price are shared state (Redis in the hosted sandbox), so the API's
 * quotes, the keeper's pushes to the on-chain stand-in feeds and the hedger's fills and marks
 * all see one market.
 *
 * The source is polled at most once per `pollMs` (default 60 s, never under 30 s) across every
 * process. When it is down the last price is kept and the market reports itself degraded; it
 * never stops quoting because the outside source is slow.
 */
import { divRound, type Rate } from "@certa/money";
import type { Pair } from "@certa/types";
import type { Clock } from "./clock.js";
import type { PriceFeed, PriceQuote } from "./interfaces.js";
import { MockVenue, type MockVenueOptions } from "./mocks.js";
import type { Scenario } from "./scenario.js";

export const SIM = Symbol.for("certa.adapter.sim");

/** Said wherever the simulated market's results are shown. */
export const SIM_MARKET_LABEL =
  "Simulated hedging market following the live EUR/USD price; edgeX/Hibachi are not on Arc testnet yet";

const WAD = 10n ** 18n;
const BPS = 10_000n;

/** The largest EUR move an overlay may set, either way (30%). */
export const MAX_EUR_MOVE_BPS = 3_000;
/** Overlays expire: 15 minutes unless asked otherwise, never over an hour. */
export const DEFAULT_OVERLAY_TTL_S = 900;
export const MAX_OVERLAY_TTL_S = 3_600;
/** A "move" ramps over this long unless asked otherwise; a "shock" jumps at once. */
export const DEFAULT_RAMP_S = 30;
export const MAX_RAMP_S = 600;
/** Poll the live source at most this often. */
export const DEFAULT_POLL_MS = 60_000;
export const MIN_POLL_MS = 30_000;
/** A stale overlay dates the feeds this far back: past the 60-second quoting limit at once. */
export const STALE_BACKDATE_MS = 120_000;
/** Without a fresh live price for this many polls, the market reports itself degraded. */
const DEGRADED_AFTER_POLLS = 5;

/** 1 / 0.918: the mock market's rate, used until the first live price arrives. */
export const FALLBACK_EUR_USD = divRound(WAD * WAD, 918_000_000_000_000_000n, "halfEven");

/** The live EUR/USD price (USD per EUR, 18 decimals) and where it came from. */
export interface ReferencePrice {
  eurUsd: bigint;
  source: string;
  /** Unix ms. */
  fetchedAt: number;
}

export type OverlayKind = "move" | "shock" | "stale";

/** What an operator set on top of the live price. */
export interface MarketOverlay {
  kind: OverlayKind;
  /** EUR against USD, bps from the live price: +1000 is EUR 10% dearer. */
  eurMoveBps: number;
  /** The shift in force when this overlay was set; a move ramps from it. */
  fromBps: number;
  rampMs: number;
  /** Unix ms. */
  setAt: number;
  expiresAt: number;
  /** Who set it (the caller's label and which token they used). */
  setBy: string;
  /** Stale only: the price frozen at `setAt` (EURC per USDC, 18 decimals) and its timestamp. */
  frozenRate?: bigint;
  frozenAt?: number;
}

export interface MarketChange {
  at: number;
  by: string;
  action: "set" | "clear";
  overlay: MarketOverlay | null;
}

/** Where the overlay and the last live price live: memory (tests, one process) or Redis. */
export interface MarketState {
  overlay(): Promise<MarketOverlay | null>;
  setOverlay(o: MarketOverlay): Promise<void>;
  clearOverlay(): Promise<void>;
  reference(): Promise<ReferencePrice | null>;
  setReference(r: ReferencePrice): Promise<void>;
  /** True for the one caller allowed to fetch the live price in this window. */
  claimFetch(windowMs: number): Promise<boolean>;
  record(c: MarketChange): Promise<void>;
  /** The newest changes first. */
  history(limit: number): Promise<MarketChange[]>;
}

const HISTORY_KEEP = 50;

export class MemoryMarketState implements MarketState {
  #overlay: MarketOverlay | null = null;
  #reference: ReferencePrice | null = null;
  #fetchUntil = 0;
  readonly #history: MarketChange[] = [];
  constructor(private readonly clock: Clock) {}

  async overlay() {
    if (this.#overlay && this.#overlay.expiresAt <= this.clock.now().getTime()) {
      this.#overlay = null;
    }
    return this.#overlay;
  }
  async setOverlay(o: MarketOverlay) {
    this.#overlay = o;
  }
  async clearOverlay() {
    this.#overlay = null;
  }
  async reference() {
    return this.#reference;
  }
  async setReference(r: ReferencePrice) {
    this.#reference = r;
  }
  async claimFetch(windowMs: number) {
    const now = this.clock.now().getTime();
    if (now < this.#fetchUntil) return false;
    this.#fetchUntil = now + windowMs;
    return true;
  }
  async record(c: MarketChange) {
    this.#history.unshift(c);
    this.#history.splice(HISTORY_KEEP);
  }
  async history(limit: number) {
    return this.#history.slice(0, limit);
  }
}

/** The few Redis commands the shared state uses (ioredis has them all). */
export interface MarketRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, px: "PX", ms: number): Promise<unknown>;
  set(key: string, value: string, px: "PX", ms: number, nx: "NX"): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(key: string): Promise<number>;
  lpush(key: string, value: string): Promise<number>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
}

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? `${x}n` : x));
const parse = <T>(s: string): T =>
  JSON.parse(s, (_k, x: unknown) =>
    typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x,
  ) as T;

/**
 * The shared state in Redis, so the API, keeper and hedger see one market. The overlay key
 * expires with the overlay (PX), so a forgotten scenario ends by itself.
 */
export class RedisMarketState implements MarketState {
  constructor(
    private readonly redis: MarketRedis,
    private readonly clock: Clock,
    private readonly prefix = "certa:sandbox:market",
  ) {}

  async overlay() {
    const raw = await this.redis.get(`${this.prefix}:overlay`);
    if (!raw) return null;
    const o = parse<MarketOverlay>(raw);
    return o.expiresAt > this.clock.now().getTime() ? o : null;
  }
  async setOverlay(o: MarketOverlay) {
    const ms = Math.max(1, o.expiresAt - this.clock.now().getTime());
    await this.redis.set(`${this.prefix}:overlay`, json(o), "PX", ms);
  }
  async clearOverlay() {
    await this.redis.del(`${this.prefix}:overlay`);
  }
  async reference() {
    const raw = await this.redis.get(`${this.prefix}:reference`);
    return raw ? parse<ReferencePrice>(raw) : null;
  }
  async setReference(r: ReferencePrice) {
    await this.redis.set(`${this.prefix}:reference`, json(r));
  }
  async claimFetch(windowMs: number) {
    const ok = await this.redis.set(`${this.prefix}:fetch`, "1", "PX", windowMs, "NX");
    return ok === "OK";
  }
  async record(c: MarketChange) {
    await this.redis.lpush(`${this.prefix}:history`, json(c));
    await this.redis.ltrim(`${this.prefix}:history`, 0, HISTORY_KEEP - 1);
  }
  async history(limit: number) {
    const rows = await this.redis.lrange(`${this.prefix}:history`, 0, limit - 1);
    return rows.map((r) => parse<MarketChange>(r));
  }
}

/** A free, keyless public source of EUR/USD (USD per EUR). */
export interface EurUsdSource {
  name: string;
  url: string;
  /** The price as a decimal string, from the parsed JSON body. */
  read(body: unknown): string;
}

export const EUR_USD_SOURCES: readonly EurUsdSource[] = [
  {
    name: "coinbase",
    url: "https://api.coinbase.com/v2/prices/EUR-USD/spot",
    read: (b) => String((b as { data: { amount: unknown } }).data.amount),
  },
  {
    // The ECB reference rate (once a working day): the fallback when Coinbase is down.
    name: "ecb-frankfurter",
    url: "https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD",
    read: (b) => String((b as { rates: { USD: unknown } }).rates.USD),
  },
];

/** "1.0845" → 1.0845 × 10^18. Only plain decimals, at most 18 places. */
export function decimalToWad(s: string): bigint {
  const m = /^(\d{1,6})(?:\.(\d{1,18}))?$/.exec(s.trim());
  if (!m) throw new Error(`not a decimal price: "${s.slice(0, 40)}"`);
  return BigInt(m[1]!) * WAD + BigInt((m[2] ?? "").padEnd(18, "0"));
}

/** A price outside this band is a broken answer, not a market (EUR/USD has stayed in it). */
const SANE_LOW = WAD / 2n;
const SANE_HIGH = 2n * WAD;

export type Fetcher = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** The first source that answers with a sane price; every failure named when none does. */
export async function fetchEurUsd(
  fetcher: Fetcher,
  sources: readonly EurUsdSource[] = EUR_USD_SOURCES,
  timeoutMs = 5_000,
): Promise<{ eurUsd: bigint; source: string }> {
  const errors: string[] = [];
  for (const s of sources) {
    try {
      const res = await fetcher(s.url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const eurUsd = decimalToWad(s.read(await res.json()));
      if (eurUsd < SANE_LOW || eurUsd > SANE_HIGH) throw new Error("price out of range");
      return { eurUsd, source: s.name };
    } catch (e) {
      errors.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new Error(`No EUR/USD source answered (${errors.join("; ")})`);
}

export type ReferenceConfig =
  | {
      kind: "live";
      fetch?: Fetcher;
      sources?: readonly EurUsdSource[];
      pollMs?: number;
      timeoutMs?: number;
    }
  /** A fixed EUR/USD price (tests, CI and the in-memory scenario runner). */
  | { kind: "fixed"; eurUsd: bigint };

export interface SimMarketOptions {
  state: MarketState;
  clock: Clock;
  reference: ReferenceConfig;
  /** Reads of the shared state are kept this long in each process (default 1 s). */
  cacheMs?: number;
}

export interface MarketHealth {
  /** live: a fresh price from the public source. fixed: a set price. degraded: the last one. */
  status: "live" | "fixed" | "degraded";
  source: string;
  eurUsd: bigint;
  fetchedAt: number | null;
  lastError: string | null;
}

export interface MarketSnapshot {
  health: MarketHealth;
  overlay: MarketOverlay | null;
  /** The EUR shift in force now, bps. */
  shiftBps: number;
  /** EURC per USDC the market trades at now (18 decimals). */
  rate: bigint;
  /** When the feeds say the price is from (unix ms): now, or the frozen time when stale. */
  updatedAt: number;
  stale: boolean;
}

export interface OverlayRequest {
  kind: OverlayKind;
  eurMoveBps?: number;
  rampSeconds?: number;
  ttlSeconds?: number;
  setBy: string;
}

export class OverlayError extends Error {
  override name = "OverlayError";
}

/** EURC per USDC from EUR/USD and an EUR shift: 1 / (eurUsd × (1 + shift)). */
export function rateFrom(eurUsd: bigint, shiftBps: number): bigint {
  return divRound(WAD * WAD * BPS, eurUsd * (BPS + BigInt(shiftBps)), "halfEven");
}

/** The shift an overlay puts on the live price at `now`. */
export function shiftAt(o: MarketOverlay | null, now: number): number {
  if (!o) return 0;
  if (o.kind !== "move" || o.rampMs <= 0 || now >= o.setAt + o.rampMs) return o.eurMoveBps;
  const done = Math.max(0, now - o.setAt) / o.rampMs;
  return Math.round(o.fromBps + (o.eurMoveBps - o.fromBps) * done);
}

export class SimMarket {
  readonly label = SIM_MARKET_LABEL;
  readonly #state: MarketState;
  readonly #clock: Clock;
  readonly #ref: ReferenceConfig;
  readonly #pollMs: number;
  readonly #cacheMs: number;
  #cached: { at: number; overlay: MarketOverlay | null; ref: ReferencePrice | null } | null = null;
  #lastError: string | null = null;
  #lastAttemptFailed = false;
  #refreshing: Promise<void> | null = null;

  constructor(o: SimMarketOptions) {
    this.#state = o.state;
    this.#clock = o.clock;
    this.#ref = o.reference;
    const poll = o.reference.kind === "live" ? (o.reference.pollMs ?? DEFAULT_POLL_MS) : 0;
    this.#pollMs = Math.max(MIN_POLL_MS, poll);
    this.#cacheMs = o.cacheMs ?? 1_000;
  }

  get state(): MarketState {
    return this.#state;
  }

  /** Fetch the live price if this process wins the window; never throws. */
  async #refresh(): Promise<void> {
    if (this.#ref.kind !== "live") return;
    const ref = this.#ref;
    if (!(await this.#state.claimFetch(this.#pollMs))) return;
    try {
      const fetcher = ref.fetch ?? (globalThis.fetch as unknown as Fetcher);
      const got = await fetchEurUsd(fetcher, ref.sources, ref.timeoutMs);
      await this.#state.setReference({ ...got, fetchedAt: this.#clock.now().getTime() });
      this.#lastError = null;
      this.#lastAttemptFailed = false;
    } catch (e) {
      this.#lastError = e instanceof Error ? e.message : String(e);
      this.#lastAttemptFailed = true;
    }
    this.#cached = null;
  }

  async #reads(): Promise<{ overlay: MarketOverlay | null; ref: ReferencePrice | null }> {
    const now = this.#clock.now().getTime();
    if (this.#cached && now - this.#cached.at < this.#cacheMs) return this.#cached;
    const [overlay, shared] = await Promise.all([this.#state.overlay(), this.#state.reference()]);
    let ref = shared;
    if (this.#ref.kind === "live" && (!ref || now - ref.fetchedAt >= this.#pollMs)) {
      // The first read waits for a price; later ones refresh in the background.
      this.#refreshing ??= this.#refresh().finally(() => (this.#refreshing = null));
      if (!ref) {
        await this.#refreshing;
        ref = await this.#state.reference();
      }
    }
    this.#cached = { at: now, overlay, ref };
    return this.#cached;
  }

  #health(ref: ReferencePrice | null): MarketHealth {
    if (this.#ref.kind === "fixed") {
      return {
        status: "fixed",
        source: "fixed",
        eurUsd: this.#ref.eurUsd,
        fetchedAt: null,
        lastError: null,
      };
    }
    if (!ref) {
      return {
        status: "degraded",
        source: "fallback (no live price yet)",
        eurUsd: FALLBACK_EUR_USD,
        fetchedAt: null,
        lastError: this.#lastError,
      };
    }
    const old = this.#clock.now().getTime() - ref.fetchedAt > DEGRADED_AFTER_POLLS * this.#pollMs;
    return {
      status: old || this.#lastAttemptFailed ? "degraded" : "live",
      source: ref.source,
      eurUsd: ref.eurUsd,
      fetchedAt: ref.fetchedAt,
      lastError: this.#lastError,
    };
  }

  /** The market now. `ignoreStale`: the price the stale overlay froze is not used. */
  async snapshot(opts: { ignoreStale?: boolean } = {}): Promise<MarketSnapshot> {
    const { overlay, ref } = await this.#reads();
    const health = this.#health(ref);
    const now = this.#clock.now().getTime();
    const shiftBps = shiftAt(overlay, now);
    if (overlay?.kind === "stale" && !opts.ignoreStale && overlay.frozenRate !== undefined) {
      return {
        health,
        overlay,
        shiftBps,
        rate: overlay.frozenRate,
        updatedAt: overlay.frozenAt ?? overlay.setAt,
        stale: true,
      };
    }
    return {
      health,
      overlay,
      shiftBps,
      rate: rateFrom(health.eurUsd, shiftBps),
      updatedAt: now,
      stale: false,
    };
  }

  async health(): Promise<MarketHealth> {
    return (await this.snapshot()).health;
  }

  /** Set an overlay (checked), record who set it, and return the market as it now stands. */
  async setOverlay(req: OverlayRequest): Promise<MarketSnapshot> {
    const now = this.#clock.now().getTime();
    const ttl = req.ttlSeconds ?? DEFAULT_OVERLAY_TTL_S;
    if (!Number.isInteger(ttl) || ttl < 10 || ttl > MAX_OVERLAY_TTL_S) {
      throw new OverlayError(`ttlSeconds must be a whole number from 10 to ${MAX_OVERLAY_TTL_S}.`);
    }
    const before = await this.snapshot();
    let overlay: MarketOverlay;
    if (req.kind === "stale") {
      overlay = {
        kind: "stale",
        eurMoveBps: before.shiftBps,
        fromBps: before.shiftBps,
        rampMs: 0,
        setAt: now,
        expiresAt: now + ttl * 1000,
        setBy: req.setBy,
        frozenRate: before.rate,
        frozenAt: now - STALE_BACKDATE_MS,
      };
    } else {
      const bps = req.eurMoveBps;
      if (bps === undefined || !Number.isInteger(bps) || Math.abs(bps) > MAX_EUR_MOVE_BPS) {
        throw new OverlayError(
          `eurMoveBps must be a whole number from -${MAX_EUR_MOVE_BPS} to ${MAX_EUR_MOVE_BPS}.`,
        );
      }
      const ramp = req.kind === "move" ? (req.rampSeconds ?? DEFAULT_RAMP_S) : 0;
      if (!Number.isInteger(ramp) || ramp < 0 || ramp > Math.min(MAX_RAMP_S, ttl)) {
        throw new OverlayError(
          `rampSeconds must be a whole number from 0 to ${MAX_RAMP_S}, and no longer than ttlSeconds.`,
        );
      }
      overlay = {
        kind: req.kind,
        eurMoveBps: bps,
        fromBps: before.shiftBps,
        rampMs: ramp * 1000,
        setAt: now,
        expiresAt: now + ttl * 1000,
        setBy: req.setBy,
      };
    }
    await this.#state.setOverlay(overlay);
    await this.#state.record({ at: now, by: req.setBy, action: "set", overlay });
    this.#cached = null;
    return this.snapshot();
  }

  /** Back to the live price. */
  async clearOverlay(by: string): Promise<MarketSnapshot> {
    await this.#state.clearOverlay();
    await this.#state.record({
      at: this.#clock.now().getTime(),
      by,
      action: "clear",
      overlay: null,
    });
    this.#cached = null;
    return this.snapshot();
  }
}

/** A price feed reading the simulated market. Both of the sandbox's feeds read the same one. */
export class SimPriceFeed implements PriceFeed {
  readonly [SIM] = true;
  constructor(
    readonly source: string,
    private readonly market: SimMarket,
    /** For the risk monitor: watch the live price, not a stale drill (see wiring). */
    private readonly opts: { ignoreStale?: boolean } = {},
  ) {}

  async getPrice(pair: Pair): Promise<PriceQuote> {
    const s = await this.market.snapshot(this.opts);
    const rate: Rate = { scaled: s.rate, base: "USDC", quote: "EURC" };
    return { pair, rate, source: this.source, updatedAt: new Date(s.updatedAt) };
  }
}

export interface SimVenueOptions extends MockVenueOptions {
  feeBps?: bigint;
  /** Annual funding, bps (positive: longs pay). Default it with `simVenueFundingBps`. */
  fundingBps: number;
}

/** Taker fee per fill at the simulated venue (bps): the pricing model's venue fee. */
export const SIM_VENUE_FEE_BPS = 2n;
/**
 * Funding at the simulated venue by default (annual bps): the configured rate gap, as a perp's
 * funding tracks it with no arbitrage. Shorts (long EUR) pay longs the USD rate less the EUR
 * rate, so a hedge locks about the fair forward that the forward points describe (decision
 * 2026-12-04). `rateBase` and `rateQuote` are config.pricing.model's SOFR and €STR.
 */
export function simVenueFundingBps(rates: { rateBase: string; rateQuote: string }): number {
  // To 0.01 bp: the decimal strings' difference without float noise.
  return Math.round((Number(rates.rateQuote) - Number(rates.rateBase)) * 1_000_000) / 100;
}

/**
 * The simulated venue: the mock perp venue's book and accounting (fills at mid ± impact, fee
 * per fill, funding, margin), priced off the simulated market. In process memory, like the
 * mock venues: a restart of the hedger starts it flat.
 */
export class SimVenue extends MockVenue {
  readonly [SIM] = true;
  constructor(scenario: Scenario, feed: PriceFeed, opts: SimVenueOptions) {
    super(scenario, feed, {
      name: "sim-venue",
      feeBps: SIM_VENUE_FEE_BPS,
      ...opts,
    });
  }
}

/**
 * The simulated market's settings from the environment (sandbox services). `rates` are the
 * configured reference rates (config.pricing.model): the venue's funding defaults to their gap.
 */
export function simOptionsFromEnv(
  env: Record<string, string | undefined>,
  rates: { rateBase: string; rateQuote: string },
): {
  reference: ReferenceConfig;
  venue: { feeBps: bigint; fundingBps: number };
} {
  const int = (name: string, fallback: number, lo: number, hi: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < lo || n > hi) {
      throw new Error(`${name} must be a whole number from ${lo} to ${hi}, not "${raw}"`);
    }
    return n;
  };
  const fixed = env.CERTA_SIM_FIXED_EURUSD?.trim();
  const pollS = int("CERTA_SIM_POLL_SECONDS", DEFAULT_POLL_MS / 1000, MIN_POLL_MS / 1000, 3_600);
  return {
    reference: fixed
      ? { kind: "fixed", eurUsd: decimalToWad(fixed) }
      : { kind: "live", pollMs: pollS * 1000 },
    venue: {
      feeBps: BigInt(int("CERTA_SIM_VENUE_FEE_BPS", Number(SIM_VENUE_FEE_BPS), 0, 100)),
      fundingBps: int("CERTA_SIM_VENUE_FUNDING_BPS", simVenueFundingBps(rates), -2_000, 2_000),
    },
  };
}
