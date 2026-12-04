/** Maturity and earnings-event times for a lock, in New York market time. */
import { closeOf, isTradingDay, nextTradingDay, nyTimeToMs } from "./market-hours.js";
import { QuoteError } from "./pricing.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function checkDate(nyDate: string): void {
  if (!DATE.test(nyDate) || Number.isNaN(Date.parse(`${nyDate}T00:00:00Z`))) {
    throw new QuoteError("Dates look like 2027-03-19.");
  }
}

/** A lock maturing on a trading day matures at its 16:00 close (unix seconds). */
export function maturityOn(nyDate: string): number {
  checkDate(nyDate);
  if (!isTradingDay(nyDate)) throw new QuoteError(`${nyDate} is not a US trading day.`);
  return Math.floor(closeOf(nyDate) / 1000);
}

export type ReleaseTiming = "before-open" | "after-close";

/**
 * An earnings lock spans the release and the first close after it: a release before the
 * open (08:00) matures that day's close; one after the close (16:30) matures the next
 * trading day's close.
 */
export function earningsSchedule(
  nyDate: string,
  timing: ReleaseTiming,
): { eventTime: number; maturity: number } {
  checkDate(nyDate);
  if (!isTradingDay(nyDate)) throw new QuoteError(`${nyDate} is not a US trading day.`);
  if (timing === "before-open") {
    return {
      eventTime: Math.floor(nyTimeToMs(nyDate, 8, 0) / 1000),
      maturity: Math.floor(closeOf(nyDate) / 1000),
    };
  }
  return {
    eventTime: Math.floor(nyTimeToMs(nyDate, 16, 30) / 1000),
    maturity: Math.floor(closeOf(nextTradingDay(nyDate)) / 1000),
  };
}
