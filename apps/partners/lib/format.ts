/**
 * Pure helpers for the dashboard: parsing form input and formatting API values. Amounts stay
 * bigint minor units (via @certa/money) from the form to the API and back; nothing here
 * puts money through a JavaScript number.
 */
import {
  MoneyError,
  formatMoney,
  fromMinorString,
  formatRate,
  parseMoney,
  parseRate,
} from "@certa/money";

export type Mode = "test" | "live";

/** What a pasted key claims to be, from its shape alone (the API is asked afterwards). */
export function keyInfo(key: string): { mode: Mode; prefix: string } | null {
  const m = /^sk_(test|live)_[A-Za-z0-9]{32,}$/.exec(key.trim());
  if (!m) return null;
  // The API shows the first 12 characters as the key's prefix.
  return { mode: m[1] as Mode, prefix: key.trim().slice(0, 12) };
}

const NEXT_BASE = "http://x.invalid";
/** Control characters (C0, DEL, C1) and backslashes: browsers strip or rewrite them in URLs. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const NEXT_UNSAFE = /[\u0000-\u001f\u007f-\u009f\\]/;

/**
 * Where to go after signing in: only a path on this site, never another origin.
 * Refuses control characters and backslashes, raw or percent-encoded (`/\t/evil.com` and
 * `/%09/evil.com` resolve to evil.com in a browser), resolves the rest against a throwaway
 * origin and keeps it only if it stays there. Returns path, query and fragment.
 */
export function safeNext(next: unknown, fallback = "/overview"): string {
  if (typeof next !== "string" || !next.startsWith("/")) return fallback;
  let decoded: string;
  try {
    decoded = decodeURIComponent(next);
  } catch {
    return fallback;
  }
  if (NEXT_UNSAFE.test(next) || NEXT_UNSAFE.test(decoded)) return fallback;
  let url: URL;
  try {
    url = new URL(next, NEXT_BASE);
  } catch {
    return fallback;
  }
  // `/.//evil.com` resolves to the path `//evil.com`, which a browser reads as another host.
  if (url.origin !== NEXT_BASE || url.pathname.startsWith("//")) return fallback;
  return url.pathname + url.search + url.hash;
}

export const MARKUP_MAX_BPS = 500;

/** Basis points as a percentage with two decimals: 25 → "0.25%", 500 → "5.00%". */
export function bpsLabel(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(Math.abs(bps % 100)).padStart(2, "0");
  return `${whole}.${frac}%`;
}

/** A markup from a form field: an integer from 0 to 500 basis points. */
export function parseMarkupBps(
  input: string,
): { ok: true; bps: number } | { ok: false; error: string } {
  const t = input.trim();
  if (!/^\d+$/.test(t)) return { ok: false, error: "Enter the markup as whole basis points." };
  const bps = Number(t);
  if (bps > MARKUP_MAX_BPS) {
    return { ok: false, error: `The markup can be at most ${MARKUP_MAX_BPS} bps (5%).` };
  }
  return { ok: true, bps };
}

/**
 * A USDC notional from a form field ("10,000.50"), as minor units. Must be positive and at
 * most `maxMinor` (the per-lock limit).
 */
export function parseUsdcNotional(
  input: string,
  maxMinor: bigint,
): { ok: true; minor: bigint } | { ok: false; error: string } {
  let minor: bigint;
  try {
    minor = parseMoney(input, "USDC").minor;
  } catch (e) {
    if (e instanceof MoneyError) {
      return { ok: false, error: "Enter an amount like 10000 or 10,000.50 (up to 6 decimals)." };
    }
    throw e;
  }
  if (minor <= 0n) return { ok: false, error: "Enter an amount above zero." };
  if (minor > maxMinor) {
    return { ok: false, error: `The most one lock can be is ${usdWhole(maxMinor)}.` };
  }
  return { ok: true, minor };
}

/** Whole dollars of a USDC minor amount, for limits in sentences: 100000000000n → "$100,000". */
export function usdWhole(minor: bigint): string {
  return `$${(minor / 1_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

export type TenorUnit = "hours" | "days";
const UNIT_SECONDS: Record<TenorUnit, number> = { hours: 3600, days: 86_400 };

/** A tenor from a count and a unit, within the range the API quotes. */
export function parseTenor(
  count: string,
  unit: string,
  range: { minSeconds: number; maxSeconds: number },
): { ok: true; seconds: number } | { ok: false; error: string } {
  if (unit !== "hours" && unit !== "days") return { ok: false, error: "Pick hours or days." };
  const t = count.trim();
  if (!/^\d{1,6}$/.test(t)) return { ok: false, error: "Enter the tenor as a whole number." };
  const seconds = Number(t) * UNIT_SECONDS[unit];
  if (seconds < range.minSeconds || seconds > range.maxSeconds) {
    return {
      ok: false,
      error: `Pick a tenor from ${formatTenor(range.minSeconds)} to ${formatTenor(range.maxSeconds)}.`,
    };
  }
  return { ok: true, seconds };
}

/** 3600 → "1 hour", 2592000 → "30 days", 5400 → "90 minutes". */
export function formatTenor(seconds: number): string {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (seconds % 86_400 === 0) return plural(seconds / 86_400, "day");
  if (seconds % 3600 === 0) return plural(seconds / 3600, "hour");
  if (seconds % 60 === 0) return plural(seconds / 60, "minute");
  return plural(seconds, "second");
}

const UTC = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

/** An API timestamp for people: "3 Dec 2026, 14:05 UTC". */
export function formatUtc(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${UTC.format(d)} UTC`;
}

/** The locked rate for display, at most 6 decimals: "0.918042 EURC per USDC". */
export function rateLabel(rate: string): string {
  try {
    return `${formatRate(parseRate(rate, "USDC", "EURC"), 6)} EURC per USDC`;
  } catch {
    return `${rate} EURC per USDC`;
  }
}

/** The currencies a side delivers and receives. The USDC leg is always the notional. */
export function legs(side: "sell_base" | "buy_base"): {
  deliver: "USDC" | "EURC";
  receive: "USDC" | "EURC";
} {
  return side === "sell_base"
    ? { deliver: "USDC", receive: "EURC" }
    : { deliver: "EURC", receive: "USDC" };
}

/** 0x12345678…cdef: long hex (addresses, hashes) shortened for tables. */
export function shortHex(hex: string, head = 6, tail = 4): string {
  return hex.length <= head + tail + 1 ? hex : `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

/** The first block of a UUID, for tables. */
export const shortId = (id: string) => id.split("-")[0] ?? id;

/**
 * What the sandbox faucet sent, from its answer (POST /v1/sandbox/faucet): EURC only when it
 * was asked for and the faucet had some, so the line never claims EURC that did not come.
 */
export function faucetSentLine(grant: {
  wallet: string;
  usdc: string;
  eurc: string;
  nextAvailableAt: string;
}): string {
  const parts = [formatMoney(fromMinorString(grant.usdc, "USDC"), { display: "code" })];
  if (/^\d+$/.test(grant.eurc) && BigInt(grant.eurc) > 0n) {
    parts.push(formatMoney(fromMinorString(grant.eurc, "EURC"), { display: "code" }));
  }
  return `Sent ${parts.join(" and ")} to ${shortHex(grant.wallet)}. Next grant from ${formatUtc(grant.nextAvailableAt)}.`;
}

/** The overview's note under "Markup earned": a floor when not every lock could be read. */
export const markupEarnedNote = (complete: boolean) =>
  complete
    ? "Sum of your markup on locks created on-chain."
    : "At least this much: the sum over the first locks read; there are more.";

/** Locks whose markup was paid: created on-chain (not still pending, not expired unopened). */
const PAID = new Set(["active", "settled", "cancelled", "defaulted"]);

/** Count locks by status and add up the markup earned, in USDC minor units. */
export function summariseLocks(locks: ReadonlyArray<{ status: string; partnerMarkup: string }>): {
  total: number;
  byStatus: Record<string, number>;
  markupMinor: bigint;
} {
  const byStatus: Record<string, number> = {};
  let markupMinor = 0n;
  for (const l of locks) {
    byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
    if (PAID.has(l.status) && /^\d+$/.test(l.partnerMarkup)) markupMinor += BigInt(l.partnerMarkup);
  }
  return { total: locks.length, byStatus, markupMinor };
}

export interface WidgetScript {
  src: string;
  /** Subresource Integrity hash ("sha384-…"), only when one is configured. */
  integrity?: string;
}

const SRI_RE = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;

/**
 * Where the Lock button's script is served from: `NEXT_PUBLIC_CERTA_WIDGET_URL` (an https URL,
 * or http on localhost), with `NEXT_PUBLIC_CERTA_WIDGET_INTEGRITY` as its SRI hash if set.
 * Null until @weaveos/widget is published somewhere we control: no snippet points at a guess.
 */
export function widgetScript(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_CERTA_WIDGET_URL: process.env.NEXT_PUBLIC_CERTA_WIDGET_URL,
    NEXT_PUBLIC_CERTA_WIDGET_INTEGRITY: process.env.NEXT_PUBLIC_CERTA_WIDGET_INTEGRITY,
  },
): WidgetScript | null {
  const raw = env.NEXT_PUBLIC_CERTA_WIDGET_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (/["<>\s]/.test(url.href)) return null;
  const integrity = env.NEXT_PUBLIC_CERTA_WIDGET_INTEGRITY?.trim();
  return integrity && SRI_RE.test(integrity) ? { src: url.href, integrity } : { src: url.href };
}

/** Shown instead of the snippet while there is no widget script URL. */
export const WIDGET_UNPUBLISHED_NOTE =
  "The widget script URL is set when @weaveos/widget is published.";

/**
 * The script-tag install of the Lock button, filled in for one customer token. Null when no
 * widget script URL is configured (see `widgetScript`).
 */
export function widgetSnippet(o: {
  script: WidgetScript | null;
  apiUrl: string;
  token: string;
  customerId: string;
  amountMinor?: string;
  tenorSeconds?: number;
  counterparty: string;
}): string | null {
  if (!o.script) return null;
  const sri = o.script.integrity
    ? ` integrity="${o.script.integrity}" crossorigin="anonymous"`
    : "";
  return `<script src="${o.script.src}"${sri}></script>
<weaveos-lock-button
  api-url="${o.apiUrl}"
  token="${o.token}"
  customer-id="${o.customerId}"
  amount="${o.amountMinor ?? "10000000"}"
  tenor="${o.tenorSeconds ?? 604800}"
  counterparty="${o.counterparty}"
></weaveos-lock-button>
<script>
  document.querySelector("weaveos-lock-button").addEventListener("weaveos-locked", (e) => {
    console.log("locked", e.detail.lockId);
  });
</script>`;
}

/** Verifying a webhook with the SDK, for the webhooks page. */
export const VERIFY_SNIPPET = `import { constructEvent } from "@weaveos/sdk";

// A route handler: read the raw body before any JSON parsing.
export async function POST(request: Request) {
  const rawBody = await request.text();
  try {
    const event = await constructEvent(
      rawBody,
      request.headers.get("weaveos-signature"),
      process.env.CERTA_WEBHOOK_SECRET!, // during a rotation: [newSecret, oldSecret]
    );
    // handle event.type, event.data …
  } catch {
    return new Response("bad signature", { status: 400 });
  }
  return new Response(null, { status: 204 });
}`;
