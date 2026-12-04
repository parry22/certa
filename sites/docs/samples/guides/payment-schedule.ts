// Lock a payment schedule: one lock per payment date, safe to retry and to run again.
// The guide shows the regions of this file; `pnpm --filter @certa/docs-site typecheck` checks
// it against @weaveos/sdk. Save as schedule.mts (it uses top-level await), then run:
// WEAVEOS_API_URL=https://… WEAVEOS_API_KEY=sk_test_… WEAVEOS_CUSTOMER_ID=… npx tsx schedule.mts
import { WeaveOS, WeaveOSError, type Lock, type Quote } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const customerId = process.env.WEAVEOS_CUSTOMER_ID!;

// #region schedule
// Your own id for this schedule. Save it with the rows before the first call: every
// Idempotency-Key derives from it, so a rerun sends the same keys.
const batchId = "acme-suppliers-2027-q1";
const rows = [
  { maturity: "2027-01-29T09:00:00Z", usdcNotional: "25000000000" }, // 25,000 USDC
  { maturity: "2027-02-26T09:00:00Z", usdcNotional: "25000000000" },
  { maturity: "2027-03-31T09:00:00Z", usdcNotional: "40000000000" }, // 40,000 USDC
];

// One key per row, step and round. A retry, or a rerun after a crash, sends the same key and
// gets the first answer back (for 24 hours), so no row is ever quoted or locked twice.
const key = (row: number, step: "quote" | "lock", round: number) =>
  `${batchId}:row-${row}:${step}:${round}`;
// #endregion

// #region limits
const limits = await weaveos.limits.get({ customerId });
for (const r of rows) {
  if (BigInt(r.usdcNotional) > BigInt(limits.remaining)) {
    throw new Error(`${r.maturity}: ${r.usdcNotional} is over the ${limits.remaining} left.`);
  }
}
// #endregion

// #region terms
const terms = (q: Quote) =>
  `${q.maturity}: ${q.usdcNotional} USDC for ${q.receiveAmount} EURC at ${q.rate}, ` +
  `fee ${q.fee}, deposit ${q.deposit} (minor units), counterparty WeaveOS`;
// #endregion

// #region existing
// Keep each lock id with its row as soon as you have it. Keys last 24 hours, so a rerun after
// that also checks the API for a lock already made for the row's date.
const locked = new Map<number, Lock>();
for (const [i, r] of rows.entries()) {
  const { data } = await weaveos.locks.list({
    customerId,
    maturityFrom: r.maturity,
    maturityTo: r.maturity,
  });
  let lock = data.find((l) => ["pending", "active", "settled"].includes(l.status));
  if (lock?.status === "pending")
    lock = await weaveos.locks.waitFor(lock.id, ["active", "expired"]);
  if (lock && lock.status !== "expired") locked.set(i, lock);
}
// #endregion

// #region rounds
const failed = new Map<number, string>();
let todo = rows.map((_, i) => i).filter((i) => !locked.has(i));

for (let round = 0; round < 3 && todo.length > 0; round++) {
  // 1. Quote every row still to do, all at once.
  const quoted = await Promise.allSettled(
    todo.map((i) =>
      weaveos.quotes.create(
        {
          pair: "USDC/EURC",
          side: "sell_base",
          usdcNotional: rows[i]!.usdcNotional,
          maturity: rows[i]!.maturity,
          customerId,
        },
        { idempotencyKey: key(i, "quote", round) },
      ),
    ),
  );

  // 2. Lock every quote at once, well inside the 30 seconds each is firm for.
  const attempts = await Promise.allSettled(
    todo.map(async (i, n) => {
      const q = quoted[n]!;
      if (q.status === "rejected") throw q.reason;
      console.log(terms(q.value));
      const lock = await weaveos.locks.create(
        { quoteId: q.value.id, execution: "managed" },
        { idempotencyKey: key(i, "lock", round) },
      );
      return weaveos.locks.waitFor(lock.id, ["active", "expired"]);
    }),
  );

  // 3. Keep what locked; requote what expired; stop on anything else.
  const next: number[] = [];
  attempts.forEach((a, n) => {
    const i = todo[n]!;
    if (a.status === "fulfilled" && a.value.status === "active") locked.set(i, a.value);
    else if (a.status === "fulfilled")
      next.push(i); // the lock expired: nothing was taken
    else if (a.reason instanceof WeaveOSError && a.reason.code === "QUOTE_EXPIRED") next.push(i);
    else failed.set(i, a.reason instanceof WeaveOSError ? a.reason.code : String(a.reason));
  });
  todo = next;
}
for (const i of todo) failed.set(i, "QUOTE_EXPIRED");
// #endregion

// #region report
for (const [i, lock] of locked) console.log(`Row ${i} locked: ${lock.id}`);
for (const [i, code] of failed) console.log(`Row ${i} (${rows[i]!.maturity}) not locked: ${code}`);
// #endregion
