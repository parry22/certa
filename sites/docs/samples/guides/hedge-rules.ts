// Hedge a recurring payment with a rule: "hedge 70% of the monthly euro payroll". The guide
// shows the regions of this file; `pnpm --filter @certa/docs-site typecheck` checks them
// against @certa-fx/sdk. Save as rules.mts (it uses top-level await), then run:
// CERTA_API_URL=https://… CERTA_API_KEY=sk_test_… CERTA_CUSTOMER_ID=… npx tsx rules.mts
import { Certa, type CertaEvent, type HedgeRuleRun } from "@certa-fx/sdk";

const certa = new Certa({
  apiKey: process.env.CERTA_API_KEY!,
  baseUrl: process.env.CERTA_API_URL!,
});
const customerId = process.env.CERTA_CUSTOMER_ID!;

// #region create
const rule = await certa.hedgeRules.create({
  customerId,
  name: "Payroll",
  pair: "USDC/EURC",
  side: "sell_base", // deliver USDC, receive EURC: a euro payment made from USDC
  amount: "45000000000", // €45,000 a month (EURC minor units)
  amountCurrency: "EURC",
  hedgeBps: 7000, // hedge 70% of it
  cadence: { type: "monthly", dayOfMonth: 25, hourUtc: 9 }, // payday, UTC
  tenorSeconds: 30 * 86_400, // lock 30 days before each payday
  execution: "managed", // sandbox: WeaveOS signs with the customer's sandbox wallet
});
console.log(`${rule.id}: next payday ${rule.nextPaymentAt}, locks at ${rule.nextRunAt}`);
// #endregion

// #region run-next
// Sandbox only: run the next payday now instead of waiting a month.
const run = await certa.sandbox.runHedgeRuleNext(rule.id);
// #endregion

// #region runs
const report = (r: HedgeRuleRun) =>
  r.outcome === "ok"
    ? `${r.paymentAt}: locked ${r.usdcNotional} USDC for ${r.targetAmount} EURC (lock ${r.lockId})`
    : `${r.paymentAt}: ${r.outcome} ${r.errorCode ?? ""} ${r.reason ?? ""}`;
console.log(report(run));
const { data: runs } = await certa.hedgeRules.runs(rule.id, { limit: 12 });
for (const r of runs) console.log(report(r)); // newest first, one per payday
// #endregion

// #region events
// In your webhook worker (see "Handle webhooks safely"): one event per run.
function onEvent(event: CertaEvent) {
  const r = event.data as HedgeRuleRun;
  if (event.type === "hedge_rule.fired") console.log(`Locked ${r.paymentAt}: ${r.lockId}`);
  if (event.type === "hedge_rule.failed") console.log(`Not locked ${r.paymentAt}: ${r.reason}`);
}
// #endregion

// #region pause
await certa.hedgeRules.pause(rule.id); // no more runs until it is resumed
await certa.hedgeRules.resume(rule.id); // from the next payday still far enough away
await certa.hedgeRules.archive(rule.id); // stop for good; its runs and locks stay readable
// #endregion

void onEvent;
