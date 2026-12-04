/**
 * Window locks (2026-12-04): the lock's rate can be used early, from a window start until
 * maturity, in parts (drawdowns); what is left settles at maturity. These helpers are pure so
 * the form, the server actions and the tests share them.
 */
import { parseMoney } from "@certa/money";

/** When the window opens, as the new-lock form offers it. */
export type WindowChoice = "none" | "now" | "half" | "last_week";

export const WINDOW_CHOICES: ReadonlyArray<{ id: WindowChoice; label: string; detail: string }> = [
  {
    id: "none",
    label: "At maturity only",
    detail: "A regular lock: everything settles at maturity.",
  },
  {
    id: "now",
    label: "Any time until maturity",
    detail: "Use the rate in parts from the moment the lock exists.",
  },
  {
    id: "half",
    label: "Second half of the term",
    detail: "Use the rate in parts from halfway to maturity.",
  },
  {
    id: "last_week",
    label: "Last 7 days",
    detail: "Use the rate in parts in the week before maturity.",
  },
];

const WEEK_MS = 7 * 86_400_000;

/**
 * The window start for a choice, as an ISO time, or null for a regular lock. `maturityMs` is the
 * requested maturity; a window that would open at or after it is refused (null with a reason).
 */
export function windowStartFor(
  choice: WindowChoice,
  nowMs: number,
  maturityMs: number,
): { windowStart: string | null; error: string | null } {
  if (choice === "none") return { windowStart: null, error: null };
  if (!(maturityMs > nowMs)) return { windowStart: null, error: "Pick a maturity in the future." };
  const at =
    choice === "now"
      ? nowMs
      : choice === "half"
        ? nowMs + Math.floor((maturityMs - nowMs) / 2)
        : maturityMs - WEEK_MS;
  if (at >= maturityMs) {
    return { windowStart: null, error: "The window must open before maturity." };
  }
  if (choice === "last_week" && at <= nowMs) {
    return {
      windowStart: null,
      error: "The lock is shorter than a week: pick “Any time until maturity” instead.",
    };
  }
  return { windowStart: new Date(at).toISOString(), error: null };
}

export function isWindowChoice(v: unknown): v is WindowChoice {
  return WINDOW_CHOICES.some((c) => c.id === v);
}

/** Where a window lock stands: before its window, inside it, or past maturity. */
export type WindowPhase = "before" | "open" | "closed";

export function windowPhase(windowStart: string, maturity: string, nowMs: number): WindowPhase {
  if (nowMs < Date.parse(windowStart)) return "before";
  if (nowMs < Date.parse(maturity)) return "open";
  return "closed";
}

/**
 * A drawdown amount as typed ("2,500" or "100.5" USDC), checked against what is left. Returns
 * USDC minor units, or a reason in plain words.
 */
export function checkDrawdown(
  text: string,
  remainingMinor: string,
): { ok: true; minor: bigint } | { ok: false; message: string } {
  let minor: bigint;
  try {
    minor = parseMoney(text.trim(), "USDC").minor;
  } catch {
    return { ok: false, message: "Enter USDC, for example 2,500." };
  }
  if (minor <= 0n) return { ok: false, message: "Enter more than zero." };
  const left = BigInt(remainingMinor);
  if (minor > left) return { ok: false, message: "That is more than is left on this lock." };
  return { ok: true, minor };
}

/** Share drawn so far, in whole percent (rounded down), for the progress bar. */
export function drawnPercent(drawnUsdc: string, remainingUsdc: string): number {
  const drawn = BigInt(drawnUsdc);
  const total = drawn + BigInt(remainingUsdc);
  if (total === 0n) return 0;
  return Number((drawn * 100n) / total);
}

/** USDC minor units as the amount field takes them, exactly ("2500.5"; no float). */
export function usdcInput(minor: string): string {
  const m = BigInt(minor);
  const whole = m / 1_000_000n;
  const frac = (m % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
