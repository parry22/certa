/**
 * Auto-hedge (hedge rules, decision 2026-12-04): "Hedge 70% of my €45,000 monthly payroll, on
 * day 25". The form's checks, the request they become, and how rules and their runs read.
 *
 * Runway's rules are always the same shape: a euro payroll paid from USDC (deliver USDC,
 * receive EURC), monthly, locked by WeaveOS from the company's sandbox wallet. The API sizes each
 * lock so its EURC leg is the hedged share of the payroll, and each lock matures on payday.
 */
import { formatMoney, fromMinorString, parseMoney, type AssetCode } from "@certa/money";
import type { HedgeCadence, HedgeRule, HedgeRuleRequest, HedgeRuleRun } from "@weaveos/sdk";
import type { AppLimits } from "./types";

/** How long before payday the lock is made: each lock's tenor. */
export const LEAD_DAYS = [7, 14, 30, 60, 90] as const;
export const DEFAULT_LEAD_DAYS = 30;
/** The API's HedgeRuleName: 1 to 60 characters, no control characters, trimmed. */
export const MAX_RULE_NAME = 60;
const NAME_RE = /^[^\p{Cc}\s](?:[^\p{Cc}]*[^\p{Cc}\s])?$/u;
const PERCENT_RE = /^(\d{1,3})(?:\.(\d{1,2}))?$/;
const INT_RE = /^\d{1,2}$/;
/** The API refuses rules that fire closer than the shortest lock, a quote's life and 5 min. */
const RULE_SLACK_SECONDS = 300;

/** The form as typed. */
export interface RuleFormInput {
  name: string;
  /** EUR, as typed ("45,000" or "45000.50"). */
  payroll: string;
  /** Percent, up to two decimals ("70" or "62.5"). */
  percent: string;
  /** Day of the month, 1 to 31. */
  day: string;
  /** Hour of payday, UTC, 0 to 23. */
  hour: string;
  /** Days before payday to lock; one of LEAD_DAYS. */
  leadDays: string;
}

export interface RuleDraft {
  name: string;
  /** EURC minor units. */
  amount: string;
  hedgeBps: number;
  dayOfMonth: number;
  hourUtc: number;
  tenorSeconds: number;
}

export type RuleCheck =
  { ok: true; draft: RuleDraft } | { ok: false; field: keyof RuleFormInput; message: string };

const no = (field: keyof RuleFormInput, message: string): RuleCheck => ({
  ok: false,
  field,
  message,
});

/** "70" → 7000, "62.5" → 6250, "0.01" → 1; null when not a percent with at most 2 decimals. */
export function percentToBps(input: string): number | null {
  const m = PERCENT_RE.exec(input.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps >= 1 && bps <= 10_000 ? bps : null;
}

/** Check the form against the API's rules, so a refusal is rare and said in plain words. */
export function checkRuleForm(
  input: RuleFormInput,
  limits: Pick<AppLimits, "minTenorSeconds" | "maxTenorSeconds" | "quoteTtlSeconds">,
): RuleCheck {
  const name = (input.name ?? "").trim() || "Payroll";
  if ([...name].length > MAX_RULE_NAME) {
    return no("name", `Names are at most ${MAX_RULE_NAME} characters.`);
  }
  if (!NAME_RE.test(name)) return no("name", "Names cannot contain control characters.");

  let amount: bigint;
  try {
    amount = parseMoney(String(input.payroll ?? "").trim(), "EURC").minor;
  } catch {
    return no("payroll", "Enter the payroll in euros, for example 45,000.");
  }
  if (amount <= 0n) return no("payroll", "Enter more than zero.");

  const hedgeBps = percentToBps(String(input.percent ?? ""));
  if (hedgeBps === null) return no("percent", "Enter a share from 0.01 to 100 percent.");

  const day = String(input.day ?? "").trim();
  const dayOfMonth = INT_RE.test(day) ? Number(day) : NaN;
  if (!(dayOfMonth >= 1 && dayOfMonth <= 31)) return no("day", "Pick a day from 1 to 31.");

  const hour = String(input.hour ?? "").trim();
  const hourUtc = INT_RE.test(hour) ? Number(hour) : NaN;
  if (!(hourUtc >= 0 && hourUtc <= 23)) return no("hour", "Pick an hour from 0 to 23 (UTC).");

  const lead = Number(input.leadDays);
  if (!LEAD_DAYS.includes(lead as (typeof LEAD_DAYS)[number])) {
    return no("leadDays", "Pick how far ahead to lock.");
  }
  const tenorSeconds = lead * 86_400;
  const min = limits.minTenorSeconds + limits.quoteTtlSeconds + RULE_SLACK_SECONDS;
  if (tenorSeconds < min || tenorSeconds > limits.maxTenorSeconds) {
    return no(
      "leadDays",
      `Locks run from ${Math.ceil(min / 3600)} hours to ${Math.floor(limits.maxTenorSeconds / 86_400)} days.`,
    );
  }
  return {
    ok: true,
    draft: { name, amount: amount.toString(), hedgeBps, dayOfMonth, hourUtc, tenorSeconds },
  };
}

/** The API request for a checked draft. */
export function ruleRequest(draft: RuleDraft, customerId: string): HedgeRuleRequest {
  return {
    customerId,
    name: draft.name,
    pair: "USDC/EURC",
    side: "sell_base",
    amount: draft.amount,
    amountCurrency: "EURC",
    hedgeBps: draft.hedgeBps,
    cadence: { type: "monthly", dayOfMonth: draft.dayOfMonth, hourUtc: draft.hourUtc },
    tenorSeconds: draft.tenorSeconds,
    execution: "managed",
  };
}

/** The hedged share of one payment, minor units, rounded down as the API does. */
export function hedgedMinor(amount: string, hedgeBps: number): bigint {
  return (BigInt(amount) * BigInt(hedgeBps)) / 10_000n;
}

/** 7000 → "70%", 6250 → "62.5%", 1 → "0.01%". */
export function percentText(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = String(bps % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}%`;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const hh = (h: number) => `${String(h).padStart(2, "0")}:00 UTC`;

/** 1 → "1st", 22 → "22nd", 13 → "13th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** "monthly on the 25th at 09:00 UTC", "weekly on Friday at …", "every 5 minutes". */
export function cadenceText(c: HedgeCadence): string {
  switch (c.type) {
    case "monthly":
      return `monthly on the ${ordinal(c.dayOfMonth)} at ${hh(c.hourUtc)}`;
    case "weekly":
      return `weekly on ${WEEKDAYS[c.dayOfWeek - 1] ?? "?"} at ${hh(c.hourUtc)}`;
    default:
      return c.everyMinutes === 1 ? "every minute" : `every ${c.everyMinutes} minutes`;
  }
}

/** 2_592_000 → "30 days", 7200 → "2 hours", 300 → "5 minutes". */
export function leadText(seconds: number): string {
  if (seconds % 86_400 === 0) {
    const d = seconds / 86_400;
    return d === 1 ? "1 day" : `${d} days`;
  }
  if (seconds >= 3600) {
    const h = Math.round(seconds / 360) / 10;
    return h === 1 ? "1 hour" : `${h} hours`;
  }
  const m = Math.round(seconds / 60);
  return m === 1 ? "1 minute" : `${m} minutes`;
}

/** "€31,500.00", or "31,500.00 USDC" with display "code". */
export const moneyText = (
  minor: string | bigint,
  currency: AssetCode,
  display: "symbol" | "code" = "symbol",
) => formatMoney(fromMinorString(minor.toString(), currency), { display });

/** "Hedge 70% of €45,000.00, monthly on the 25th at 09:00 UTC". */
export function ruleSentence(
  r: Pick<HedgeRule, "hedgeBps" | "amount" | "amountCurrency" | "cadence">,
): string {
  return `Hedge ${percentText(r.hedgeBps)} of ${moneyText(r.amount, r.amountCurrency)}, ${cadenceText(r.cadence)}`;
}

export type OutcomeTone = "positive" | "caution" | "negative" | "neutral";

/** A run's outcome as a badge: what happened, in two or three words. */
export function outcomeView(
  run: Pick<HedgeRuleRun, "outcome" | "errorCode" | "attempts" | "lockId">,
): { label: string; tone: OutcomeTone } {
  switch (run.outcome) {
    case "ok":
      return run.lockId
        ? { label: "Locked", tone: "positive" }
        : { label: "Due event sent", tone: "positive" };
    case "refused":
      if (run.errorCode === "MISSED") return { label: "Missed", tone: "neutral" };
      if (run.errorCode === "RULE_PAUSED") return { label: "Skipped: paused", tone: "neutral" };
      return { label: "Refused", tone: "caution" };
    case "failed":
      return { label: "Failed", tone: "negative" };
    default:
      return run.attempts > 1
        ? { label: "Retrying", tone: "caution" }
        : { label: "In progress", tone: "caution" };
  }
}

/** Runs that locked in a row, counting back from the newest finished run (newest first in). */
export function okStreak(runs: ReadonlyArray<Pick<HedgeRuleRun, "outcome">>): number {
  let n = 0;
  for (const r of runs) {
    if (r.outcome === "running") continue;
    if (r.outcome !== "ok") break;
    n++;
  }
  return n;
}

/** Any run still in flight: the page refreshes itself until none is. */
export const anyRunning = (runs: ReadonlyArray<Pick<HedgeRuleRun, "outcome">>) =>
  runs.some((r) => r.outcome === "running");
