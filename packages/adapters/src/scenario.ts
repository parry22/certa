/**
 * Scriptable market and outage scenarios shared by every mock.
 *
 * Steps are relative to the scenario start. A step is either written as data or in
 * the one-line form, e.g.:
 *   "USDC/EURC +3% at minute 5"
 *   "USDC/EURC -1.5% at second 30"
 *   "feed chainlink stale at minute 2"
 *   "feed chainlink live at minute 4"     (unfreezes a stale feed)
 *   "feed stablefx skew +0.2% at minute 1"
 *   "venue down at minute 3 for 60 seconds"          (every venue)
 *   "venue alpha down at minute 3 for 60 seconds"    (one venue, by name)
 */
import type { Pair } from "@certa/types";
import { PAIRS } from "@certa/types";
import type { Clock } from "./clock.js";

export type ScenarioStep =
  | { atMs: number; kind: "move"; pair: Pair; bps: number }
  | { atMs: number; kind: "feedStale"; source: string }
  | { atMs: number; kind: "feedLive"; source: string }
  | { atMs: number; kind: "feedSkew"; source: string; bps: number }
  | { atMs: number; kind: "venueDown"; durationMs: number; venue?: string };

const UNIT_MS = { second: 1_000, minute: 60_000, hour: 3_600_000 } as const;

/** Percent string like "+3", "-1.5", "0.25" → integer basis points, exactly. */
function pctToBps(pct: string): number {
  const m = /^([+-])?(\d+)(?:\.(\d{1,2}))?$/.exec(pct);
  if (!m) throw new Error(`Invalid percent "${pct}" (max 2 decimals)`);
  const [, sign, whole = "0", frac = ""] = m;
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return sign === "-" ? -bps : bps;
}

function at(n: string, unit: string): number {
  return Number(n) * UNIT_MS[unit as keyof typeof UNIT_MS];
}

export function parseStep(line: string): ScenarioStep {
  const s = line.trim();
  let m = /^(\S+\/\S+) ([+-]?[\d.]+)% at (second|minute|hour) (\d+)$/.exec(s);
  if (m) {
    const [, pair = "", pct = "", unit = "", n = ""] = m;
    if (!(PAIRS as readonly string[]).includes(pair)) throw new Error(`Unknown pair "${pair}"`);
    return { atMs: at(n, unit), kind: "move", pair: pair as Pair, bps: pctToBps(pct) };
  }
  m = /^feed (\S+) (stale|live) at (second|minute|hour) (\d+)$/.exec(s);
  if (m) {
    const [, source = "", state = "", unit = "", n = ""] = m;
    return { atMs: at(n, unit), kind: state === "stale" ? "feedStale" : "feedLive", source };
  }
  m = /^feed (\S+) skew ([+-]?[\d.]+)% at (second|minute|hour) (\d+)$/.exec(s);
  if (m) {
    const [, source = "", pct = "", unit = "", n = ""] = m;
    return { atMs: at(n, unit), kind: "feedSkew", source, bps: pctToBps(pct) };
  }
  m = /^venue (?:(\S+) )?down at (second|minute|hour) (\d+) for (\d+) (seconds|minutes)$/.exec(s);
  if (m) {
    const [, venue, unit = "", n = "", d = "", dUnit = ""] = m;
    const durationMs = at(d, dUnit.replace(/s$/, ""));
    return venue
      ? { atMs: at(n, unit), kind: "venueDown", durationMs, venue }
      : { atMs: at(n, unit), kind: "venueDown", durationMs };
  }
  throw new Error(`Cannot parse scenario step: "${line}"`);
}

/** The market state at the clock's current time, derived from the steps. */
export class Scenario {
  readonly steps: readonly ScenarioStep[];
  readonly #startMs: number;

  constructor(
    readonly clock: Clock,
    steps: Array<ScenarioStep | string> = [],
  ) {
    this.#startMs = clock.now().getTime();
    this.steps = steps
      .map((s) => (typeof s === "string" ? parseStep(s) : s))
      .sort((a, b) => a.atMs - b.atMs);
  }

  elapsedMs(): number {
    return this.clock.now().getTime() - this.#startMs;
  }

  #active(): ScenarioStep[] {
    const t = this.elapsedMs();
    return this.steps.filter((s) => s.atMs <= t);
  }

  /** Compounded moves applied up to `atMs` (default now), as an exact fraction. */
  moveFactor(pair: Pair, atMs: number = this.elapsedMs()): [bigint, bigint] {
    let num = 1n;
    let den = 1n;
    for (const s of this.steps) {
      if (s.atMs <= atMs && s.kind === "move" && s.pair === pair) {
        num *= BigInt(10_000 + s.bps);
        den *= 10_000n;
      }
    }
    return [num, den];
  }

  /**
   * When the feed froze (ms since start), or null if it is live. A "feedStale" step
   * freezes the feed until a later "feedLive" step for the same source unfreezes it;
   * a second "stale" while already frozen keeps the original freeze time.
   */
  feedStaleSince(source: string): number | null {
    let frozenAt: number | null = null;
    for (const s of this.#active()) {
      if (s.kind === "feedStale" && s.source === source) frozenAt ??= s.atMs;
      else if (s.kind === "feedLive" && s.source === source) frozenAt = null;
    }
    return frozenAt;
  }

  /** Total skew applied to a feed by steps up to `atMs` (default now). */
  feedSkewBps(source: string, atMs: number = this.elapsedMs()): number {
    return this.steps
      .filter(
        (s): s is Extract<ScenarioStep, { kind: "feedSkew" }> =>
          s.kind === "feedSkew" && s.source === source && s.atMs <= atMs,
      )
      .reduce((acc, s) => acc + s.bps, 0);
  }

  /** Whether `venue` (or, with no name, any step naming no venue) is down now. */
  venueDown(venue?: string): boolean {
    const t = this.elapsedMs();
    return this.steps.some(
      (s) =>
        s.kind === "venueDown" &&
        (s.venue === undefined || s.venue === venue) &&
        s.atMs <= t &&
        t < s.atMs + s.durationMs,
    );
  }

  startTime(): Date {
    return new Date(this.#startMs);
  }
}
