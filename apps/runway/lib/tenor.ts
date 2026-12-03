/**
 * Maturity presets and time-zone maths. Pure: no Next, no API, safe in the browser.
 */

export const HOUR = 3600;
export const DAY = 24 * HOUR;

/** Where the weekend bridge ends: Monday 08:00 in Central European time (CET or CEST). */
export const BRIDGE_TIME_ZONE = "Europe/Paris";
export const BRIDGE_OPEN_HOUR = 8;
export const BRIDGE_CAP_HOURS = 72;

export interface TenorPreset {
  id: string;
  label: string;
  seconds: number;
  detail?: string;
}

interface WallTime {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallTime(ms: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
  };
}

/** How far `timeZone` is ahead of UTC at instant `ms`, in milliseconds. */
function offsetMs(ms: number, timeZone: string): number {
  const w = wallTime(ms, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant (ms) of a wall-clock hour in a time zone. Days past month end roll over. */
export function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour);
  const first = offsetMs(guess, timeZone);
  const t = guess - first;
  const second = offsetMs(t, timeZone);
  return second === first ? t : guess - second;
}

/**
 * Seconds from `now` to the next Monday 08:00 Central European time, in whole hours,
 * capped at 72 hours and at least one hour: Friday close to Monday open.
 */
export function weekendBridgeSeconds(now: Date, cap = BRIDGE_CAP_HOURS): number {
  const nowMs = now.getTime();
  const w = wallTime(nowMs, BRIDGE_TIME_ZONE);
  const weekday = new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay(); // 0 = Sunday
  let days = (1 - weekday + 7) % 7;
  let target = zonedToUtc(w.year, w.month, w.day + days, BRIDGE_OPEN_HOUR, BRIDGE_TIME_ZONE);
  if (target <= nowMs) {
    days += 7;
    target = zonedToUtc(w.year, w.month, w.day + days, BRIDGE_OPEN_HOUR, BRIDGE_TIME_ZONE);
  }
  const hours = Math.ceil((target - nowMs) / 3_600_000);
  return Math.min(cap, Math.max(1, hours)) * HOUR;
}

/** "1 hour", "36 hours", "7 days", "1 day 6 hours". */
export function describeTenor(seconds: number): string {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (seconds <= 72 * HOUR && seconds % HOUR === 0) return plural(seconds / HOUR, "hour");
  if (seconds % DAY === 0) return plural(seconds / DAY, "day");
  const d = Math.floor(seconds / DAY);
  const h = Math.round((seconds % DAY) / HOUR);
  if (d === 0) return plural(Math.max(1, h), "hour");
  return h ? `${plural(d, "day")} ${plural(h, "hour")}` : plural(d, "day");
}

/** The presets the new-lock form offers, the weekend bridge computed from `now`. */
export function tenorPresets(now: Date): TenorPreset[] {
  const bridge = weekendBridgeSeconds(now);
  return [
    { id: "1h", label: "1 hour", seconds: HOUR },
    { id: "24h", label: "24 hours", seconds: 24 * HOUR },
    { id: "48h", label: "48 hours", seconds: 48 * HOUR },
    { id: "72h", label: "72 hours", seconds: 72 * HOUR },
    {
      id: "weekend",
      label: `Weekend bridge · ${bridge / HOUR}h`,
      seconds: bridge,
      detail: "Friday close to Monday open: until the next Monday 08:00 CET, at most 72 hours.",
    },
    ...[7, 30, 60, 90, 180, 365].map((d) => ({
      id: `${d}d`,
      label: `${d} days`,
      seconds: d * DAY,
    })),
  ];
}
