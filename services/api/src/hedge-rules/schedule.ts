/**
 * When a hedge rule's payments fall. Pure date arithmetic in UTC, no database.
 *
 * A rule hedges a recurring payment. Each payment instant is a slot; the rule fires
 * `tenorSeconds` before it, and the lock it makes matures on the payment instant itself. So a
 * monthly payroll on the 25th with a 30-day tenor fires around the 25th of the month before.
 */

export type Cadence =
  | { type: "monthly"; dayOfMonth: number; hourUtc: number }
  | { type: "weekly"; dayOfWeek: number; hourUtc: number }
  | { type: "minutes"; everyMinutes: number };

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const daysIn = (year: number, month0: number) =>
  new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();

/** The payment of `month0` (0–11) in `year` for a monthly cadence: day N, or the month's last day. */
function monthlySlot(c: { dayOfMonth: number; hourUtc: number }, year: number, month0: number) {
  const day = Math.min(c.dayOfMonth, daysIn(year, month0));
  return Date.UTC(year, month0, day, c.hourUtc);
}

/** The first payment strictly after `t`. */
export function slotAfter(c: Cadence, t: Date): Date {
  const ms = t.getTime();
  switch (c.type) {
    case "minutes": {
      // Aligned to the clock, as cron would: every N minutes since the epoch.
      const step = c.everyMinutes * 60_000;
      return new Date((Math.floor(ms / step) + 1) * step);
    }
    case "weekly": {
      const d = new Date(ms);
      // ISO weekday of t: Monday 1 … Sunday 7.
      const iso = ((d.getUTCDay() + 6) % 7) + 1;
      const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      let s = midnight + ((c.dayOfWeek - iso + 7) % 7) * DAY_MS + c.hourUtc * HOUR_MS;
      if (s <= ms) s += 7 * DAY_MS;
      return new Date(s);
    }
    case "monthly": {
      const d = new Date(ms);
      let year = d.getUTCFullYear();
      let month0 = d.getUTCMonth();
      let s = monthlySlot(c, year, month0);
      while (s <= ms) {
        month0 += 1;
        if (month0 === 12) {
          month0 = 0;
          year += 1;
        }
        s = monthlySlot(c, year, month0);
      }
      return new Date(s);
    }
  }
}

/** When the run for the payment at `slot` is due: `tenorSeconds` before it. */
export const fireAt = (slot: Date, tenorSeconds: number) =>
  new Date(slot.getTime() - tenorSeconds * 1000);

/**
 * The first payment a rule created (or resumed) at `now` hedges: the earliest whose run falls
 * after now, so a new rule never starts by catching up on the past.
 */
export function firstSlot(c: Cadence, tenorSeconds: number, now: Date): Date {
  return slotAfter(c, new Date(now.getTime() + tenorSeconds * 1000));
}

/** Slots a single pass looks back over before giving up on the oldest (a long outage). */
export const MAX_CATCH_UP = 12;

/**
 * The payments due at `now`, starting from the rule's next one: the newest is the one to run,
 * the others were missed (the keeper was down for over a period). At most MAX_CATCH_UP missed
 * slots are returned, the newest ones; `skipped` counts any older ones dropped. `next` is the
 * payment after the newest due one. Empty `due` when the next run is not due yet.
 */
export function dueSlots(
  c: Cadence,
  tenorSeconds: number,
  nextSlot: Date,
  now: Date,
): { run: Date | null; missed: Date[]; skipped: number; next: Date } {
  if (fireAt(nextSlot, tenorSeconds) > now) {
    return { run: null, missed: [], skipped: 0, next: nextSlot };
  }
  const due: Date[] = [nextSlot];
  let skipped = 0;
  let s = slotAfter(c, nextSlot);
  // Bounded: a one-minute rule left behind for a year is about half a million steps of cheap
  // arithmetic; anything past that resets to the first slot from now.
  for (let i = 0; i < 1_000_000 && fireAt(s, tenorSeconds) <= now; i++) {
    due.push(s);
    if (due.length > MAX_CATCH_UP + 1) {
      due.shift();
      skipped++;
    }
    s = slotAfter(c, s);
  }
  if (fireAt(s, tenorSeconds) <= now) {
    const first = firstSlot(c, tenorSeconds, now);
    return { run: null, missed: due, skipped, next: first };
  }
  const run = due.pop()!;
  return { run, missed: due, skipped, next: s };
}

/** Validation of a cadence, in plain words; null when fine. */
export function cadenceProblem(c: Cadence): { field: string; message: string } | null {
  const int = (n: unknown) => typeof n === "number" && Number.isInteger(n);
  switch (c.type) {
    case "monthly":
      if (!int(c.dayOfMonth) || c.dayOfMonth < 1 || c.dayOfMonth > 31) {
        return { field: "cadence.dayOfMonth", message: "Pick a day of the month from 1 to 31." };
      }
      break;
    case "weekly":
      if (!int(c.dayOfWeek) || c.dayOfWeek < 1 || c.dayOfWeek > 7) {
        return { field: "cadence.dayOfWeek", message: "Pick a weekday from 1 (Monday) to 7." };
      }
      break;
    case "minutes":
      if (!int(c.everyMinutes) || c.everyMinutes < 1 || c.everyMinutes > 1440) {
        return { field: "cadence.everyMinutes", message: "Pick from 1 to 1440 minutes." };
      }
      return null;
  }
  if (!int(c.hourUtc) || c.hourUtc < 0 || c.hourUtc > 23) {
    return { field: "cadence.hourUtc", message: "Pick an hour from 0 to 23 (UTC)." };
  }
  return null;
}
