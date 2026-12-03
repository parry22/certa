import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Code } from "../../../components/code";
import { guideSample } from "../../../lib/content";
import { FACTS as F } from "../../../lib/facts";
import { GUIDES, type GuideSlug } from "../../../lib/guides";

export const dynamicParams = false;
export const generateStaticParams = () => GUIDES.map((g) => ({ slug: g.slug }));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return { title: GUIDES.find((x) => x.slug === slug)?.title ?? "Guide" };
}

const BODY: Record<GuideSlug, () => ReactNode> = {
  "lock-an-invoice": () => (
    <>
      <p>
        Your customer owes EUR in 30 days and holds USDC. Lock the rate now so the EURC they receive
        at maturity is fixed. In live mode the customer signs with their own wallet (
        <code>execution: &quot;unsigned&quot;</code>); the sandbox can also sign for them (
        <code>managed</code>).
      </p>
      <h2>1. Register the customer and their wallet</h2>
      <Code>{`
const customer = await certa.customers.create({
  name: "Acme GmbH",
  country: "DE",
  wallets: ["0xCustomerWallet…"],
});
await certa.customers.startKyb(customer.id, { company: "Acme GmbH", country: "DE" });
`}</Code>
      <p>
        Wait for the <code>customer.kyb_updated</code> event (or <code>waitForKyb</code>) before
        quoting: a quote for a customer without KYB is refused with{" "}
        <Link href="/errors#kyb_required">KYB_REQUIRED</Link>.
      </p>
      <h2>2. Quote for the invoice date</h2>
      <Code>{`
const quote = await certa.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base",                 // the customer delivers USDC, receives EURC
  usdcNotional: "9500000000",        // 9,500 USDC in minor units
  maturity: "2027-01-04T09:00:00Z",  // the invoice due date
  customerId: customer.id,
});
// Show quote.receiveAmount, quote.fee and quote.deposit to the customer now:
// the quote is firm for ${F.quoteTtlSeconds} seconds.
`}</Code>
      <h2>3. Lock, and have the customer sign</h2>
      <Code>{`
const lock = await certa.locks.create({ quoteId: quote.id, execution: "unsigned" });
for (const tx of lock.transactions) {
  // Send each with the customer's wallet, in order: approve, then createLock.
  await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value) });
}
const active = await certa.locks.waitFor(lock.id, ["active", "expired"]);
`}</Code>
      <p>
        The transactions must land before the quote expires; if they do not, the lock ends as{" "}
        <code>expired</code> and nothing is taken.
      </p>
      <h2>4. Settle at maturity</h2>
      <p>
        From maturity, settle with <code>POST /v1/locks/{"{id}"}/settle</code>: it returns the
        transactions that approve and deliver the USDC. Once the delivery is approved, the keeper
        settles the lock if you do not. Listen for <code>lock.maturing</code> to remind the
        customer, and <code>lock.settled</code> to mark the invoice paid. Without delivery{" "}
        {F.graceHours} hours after maturity, the lock defaults (see{" "}
        <Link href="/concepts#defaults">Defaults</Link>).
      </p>
    </>
  ),
  webhooks: () => (
    <>
      <p>
        {`Certa POSTs each event to your endpoint and signs it. Check the signature on the raw body, answer 2xx quickly, and handle each event id once.`}
      </p>
      <h2>1. Register an endpoint</h2>
      <Code>{`
const hook = await certa.webhooks.create({
  url: "https://example.com/certa/webhooks",
  events: ["lock.created", "lock.settled", "lock.cancelled", "lock.defaulted", "deposit.low"],
});
// hook.secret is shown once: store it as a secret (for example CERTA_WEBHOOK_SECRET).
`}</Code>
      <p>
        Endpoints must be HTTPS (HTTP only for local runs). For a laptop, use a tunnel that gives
        you a public HTTPS URL that forwards to <code>localhost</code>.
      </p>
      <h2>2. Verify, then parse</h2>
      <Code>{`
import { constructEvent } from "@certa/sdk";

app.post("/certa/webhooks", express.raw({ type: "application/json" }), async (req, res) => {
  let event;
  try {
    event = await constructEvent(
      req.body.toString("utf8"),            // the raw body, exactly as received
      req.header("Certa-Signature"),
      process.env.CERTA_WEBHOOK_SECRET!,
    );
  } catch {
    return res.sendStatus(400);
  }
  res.sendStatus(200);                      // answer first, work after
  await queue.add(event);                   // dedupe on event.id in the worker
});
`}</Code>
      <p>In Python:</p>
      <Code>{`
from certa import construct_event

event = construct_event(request.get_data(as_text=True),
                        request.headers.get("Certa-Signature"),
                        os.environ["CERTA_WEBHOOK_SECRET"])
`}</Code>
      <h2>3. Rules that keep you safe</h2>
      <ul>
        <li>
          The header is <code>Certa-Signature: t=…,v1=…</code>. Signatures older than 5 minutes are
          refused, which stops replays of captured requests.
        </li>
        <li>
          A non-2xx answer is retried after 1, 5 and 30 minutes, then 2, 6 and 12 hours, for up to
          24 hours. So the same event can arrive more than once: store <code>event.id</code> and
          skip ones you have seen.
        </li>
        <li>
          Events can arrive out of order. Read the current state with{" "}
          <code>GET /v1/locks/{"{id}"}</code> when order matters.
        </li>
        <li>
          After you rotate the secret (<code>POST /v1/webhooks/{"{id}"}/rotate-secret</code>),
          deliveries carry both signatures for 24 hours: pass both secrets while you switch.
        </li>
        <li>
          Missed something? <code>GET /v1/events</code> lists every event, and{" "}
          <code>POST /v1/events/{"{id}"}/replay</code> sends one again.
        </li>
      </ul>
    </>
  ),
  "lock-button": () => (
    <>
      <p>
        The Lock button shows the customer the guaranteed amount, fee, deposit and settlement date,
        and locks on a click. It runs in the browser, so it never gets your API key: your server
        gives it a short-lived customer token.
      </p>
      <h2>1. A customer token, from your server</h2>
      <Code>{`
// Valid 15 minutes, for one customer, from one origin. It can only quote, lock and read.
const { token } = await certa.customerTokens.create({
  customerId,
  origin: "https://shop.example.com",
});
`}</Code>
      <h2>2. The button, in your page</h2>
      <Code>{`
<script src="https://unpkg.com/@certa/widget@0.1.0/dist/certa-widget.js"></script>
<certa-lock-button
  api-url="https://sandbox-api.example.com"
  token="ct_test_…"
  customer-id="…"
  amount="10000000"
  tenor="604800"
  terms-url="https://example.com/terms"
></certa-lock-button>
<script>
  document.querySelector("certa-lock-button")
    .addEventListener("certa-locked", (e) => saveLock(e.detail.lockId));
</script>
`}</Code>
      <p>Or in React:</p>
      <Code>{`
import { LockButton } from "@certa/widget/react";

<LockButton apiUrl={apiUrl} token={token} customerId={customerId}
  amount="10000000" tenor={604800} onLocked={(lock) => saveLock(lock.id)} />
`}</Code>
      <h2>3. Live mode: the customer signs</h2>
      <p>
        With <code>execution=&quot;unsigned&quot;</code>, the button hands the lock&apos;s
        transactions to your <code>onTransactions</code> callback, which signs them with the
        customer&apos;s wallet. The widget has no wallet library inside.
      </p>
      <h2>Theming</h2>
      <p>
        Set <code>theme</code> to <code>light</code>, <code>dark</code> or <code>auto</code>, and
        override CSS variables such as <code>--certa-accent</code> and <code>--certa-radius</code>{" "}
        on the element. Keep text contrast at 4.5:1 or more.
      </p>
    </>
  ),
  "sandbox-testing": () => (
    <>
      <p>
        The sandbox tools let you reach every outcome in minutes. They work only with{" "}
        <code>sk_test_</code> keys; live keys get{" "}
        <Link href="/errors#not_available_in_mode">NOT_AVAILABLE_IN_MODE</Link>.
      </p>
      <h2>Test funds</h2>
      <Code>{`
await certa.sandbox.faucet({ customerId });  // 25 USDC (and 25 EURC if available), once a day
`}</Code>
      <h2>Move time forward</h2>
      <Code>{`
await certa.sandbox.advance(lockId, "maturity");   // the lock can settle now
await certa.sandbox.advance(lockId, "grace_end");  // no delivery: the keeper defaults it
`}</Code>
      <p>
        Time travel moves the lock&apos;s maturity earlier on the sandbox chain. The indexer and
        keeper then act as they would on the real date: <code>lock.settled</code> after a settle, or{" "}
        <code>lock.defaulted</code> once the grace has passed.
      </p>
      <h2>Move the market</h2>
      <Code>{`
await certa.sandbox.moveRate(-500, 600);  // -5% for 10 minutes, for your organisation only
`}</Code>
      <p>
        A rate move changes the marks of your open locks: the cancel price, the settlement preview
        and <code>deposit.low</code>. New quotes keep the real rate, because the contract refuses
        rates far from the oracle.
      </p>
      <h2>Expire a quote</h2>
      <Code>{`
await certa.sandbox.expireQuote(quote.id);
await certa.locks.create({ quoteId: quote.id });  // refused: QUOTE_EXPIRED
`}</Code>
      <h2>A test plan</h2>
      <table>
        <thead>
          <tr>
            <th>Outcome</th>
            <th>How</th>
            <th>Event</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Settled</td>
            <td>advance to maturity, then settle</td>
            <td>
              <code>lock.settled</code>
            </td>
          </tr>
          <tr>
            <td>Cancelled at a cost</td>
            <td>moveRate, then cancel</td>
            <td>
              <code>lock.cancelled</code>
            </td>
          </tr>
          <tr>
            <td>Deposit low</td>
            <td>a large moveRate against the lock</td>
            <td>
              <code>deposit.low</code>
            </td>
          </tr>
          <tr>
            <td>Defaulted</td>
            <td>advance to grace_end, do not settle</td>
            <td>
              <code>lock.defaulted</code>
            </td>
          </tr>
          <tr>
            <td>Quote expired</td>
            <td>expireQuote, then lock</td>
            <td>
              <Link href="/errors#quote_expired">QUOTE_EXPIRED</Link>
            </td>
          </tr>
        </tbody>
      </table>
    </>
  ),
  "weekend-and-intraday-locks": () => (
    <>
      <p>
        FX venues close for the weekend; stablecoin payments do not. A lock can run from{" "}
        {F.minTenorHours} hour to {F.maxTenorDays} days, so it can cover the hours between
        Friday&apos;s close and Monday&apos;s open, or a few hours of one trading day.
      </p>
      <p>
        <strong>Mainnet:</strong> weekend locks need a 24/7 hedge venue on Arc before mainnet
        (decision of 2026-12-02). In the sandbox they work today, on Arc testnet.
      </p>
      <h2>1. Show the terms, not just the rate</h2>
      <p>
        Every quote carries the fee, the deposit and the maturity. Show them, and the counterparty,
        beside the rate:
      </p>
      <Code>{guideSample("weekend-locks", "terms")}</Code>
      <h2>2. Friday&apos;s close to Monday&apos;s open</h2>
      <p>
        From 17:00 UTC on Friday to 08:00 UTC on Monday is 63 hours. Send the length as{" "}
        <code>tenorSeconds</code>, or the date as <code>maturity</code>: one or the other, not both.
      </p>
      <Code>{guideSample("weekend-locks", "weekend")}</Code>
      <h2>3. An intraday lock</h2>
      <Code>{guideSample("weekend-locks", "intraday")}</Code>
      <p>
        Under {F.minTenorHours} hour, or over {F.maxTenorDays} days, the quote is refused with{" "}
        <Link href="/errors#tenor_out_of_range">TENOR_OUT_OF_RANGE</Link>, whose message gives the
        allowed range:
      </p>
      <Code>{guideSample("weekend-locks", "too-short")}</Code>
      <table>
        <thead>
          <tr>
            <th>Lock</th>
            <th>tenorSeconds</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>The shortest: {F.minTenorHours} hour</td>
            <td>
              <code>3600</code>
            </td>
          </tr>
          <tr>
            <td>Friday 17:00 UTC to Monday 08:00 UTC (63 hours)</td>
            <td>
              <code>226800</code>
            </td>
          </tr>
          <tr>
            <td>A long weekend (72 hours)</td>
            <td>
              <code>259200</code>
            </td>
          </tr>
          <tr>
            <td>The longest: {F.maxTenorDays} days</td>
            <td>
              <code>{String(F.maxTenorDays * 86_400)}</code>
            </td>
          </tr>
        </tbody>
      </table>
      <h2>4. Lock within {F.quoteTtlSeconds} seconds</h2>
      <Code>{guideSample("weekend-locks", "lock")}</Code>
      <p>
        A short lock is a lock like any other: the deposit ({F.deposit}) and fee ({F.fee}) are taken
        when it is created, at most {F.maxPerLock} per lock, and it settles from maturity. Without
        delivery {F.graceHours} hours after maturity it defaults, so a lock maturing at 08:00 UTC on
        Monday can default from 08:00 UTC on Wednesday. Listen for <code>lock.maturing</code> and{" "}
        <code>lock.settled</code> as usual (see{" "}
        <Link href="/guides/webhooks">Handle webhooks safely</Link>).
      </p>
    </>
  ),
  "payment-schedule": () => (
    <>
      <p>
        A customer owes a supplier on several dates. Lock each payment with its own lock: one
        maturity, one deposit and one fee per date. The code below quotes every row, locks every
        quote, and can be retried or run again without locking any row twice.
      </p>
      <h2>1. A batch id, and one key per row</h2>
      <Code>{guideSample("payment-schedule", "schedule")}</Code>
      <p>
        Every POST takes an <code>Idempotency-Key</code>. Replaying a key with the same body returns
        the first response, refusals included; with a different body it fails with{" "}
        <Link href="/errors#idempotency_key_reused">IDEMPOTENCY_KEY_REUSED</Link>. That is why the
        lock key carries the round: a requote is a new quote, so its lock is a new request.
      </p>
      <h2>2. Check the limits first</h2>
      <Code>{guideSample("payment-schedule", "limits")}</Code>
      <p>
        One lock can be at most {F.maxPerLock}, and one customer can have at most {F.maxPerCustomer}{" "}
        in active locks. The second limit counts the locks you are creating, so a long schedule can
        pass this check and still meet <Link href="/errors#limit_exceeded">LIMIT_EXCEEDED</Link>{" "}
        partway through: that row fails and the rest go on (step 5). Each lock also takes its
        deposit ({F.deposit}) and fee ({F.fee}) when it is created, so the wallet needs all of them
        at once.
      </p>
      <h2>3. Skip rows that are already locked</h2>
      <Code>{guideSample("payment-schedule", "existing")}</Code>
      <h2>4. Quote all, then lock all, within {F.quoteTtlSeconds} seconds</h2>
      <Code>{guideSample("payment-schedule", "terms")}</Code>
      <Code>{guideSample("payment-schedule", "rounds")}</Code>
      <p>
        Each quote is firm for {F.quoteTtlSeconds} seconds, so the code quotes every row first, then
        locks them all at once. A row whose quote expired (
        <Link href="/errors#quote_expired">QUOTE_EXPIRED</Link>) or whose lock did not land in time
        (status <code>expired</code>; nothing is taken) is quoted again in the next round, with new
        keys. Quotes are limited to {F.quotesPerMinute} a minute per key: split a longer schedule.
        With <code>execution: &quot;unsigned&quot;</code> in live mode, the customer&apos;s wallet
        must send every lock&apos;s transactions before its quote&apos;s <code>expiresAt</code>.
      </p>
      <h2>5. Handle partial failure</h2>
      <Code>{guideSample("payment-schedule", "report")}</Code>
      <p>Locked rows stay locked. For the others, the error code says what to do:</p>
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>What to do</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <Link href="/errors#limit_exceeded">LIMIT_EXCEEDED</Link>
            </td>
            <td>Lock a smaller amount, or wait until earlier locks settle</td>
          </tr>
          <tr>
            <td>
              <Link href="/errors#kyb_required">KYB_REQUIRED</Link>
            </td>
            <td>
              Finish the customer&apos;s KYB, then run the schedule again: locked rows are skipped
            </td>
          </tr>
          <tr>
            <td>
              <Link href="/errors#insufficient_liquidity">INSUFFICIENT_LIQUIDITY</Link>
            </td>
            <td>Retry later, or split the row into smaller locks</td>
          </tr>
          <tr>
            <td>
              <Link href="/errors#tenor_out_of_range">TENOR_OUT_OF_RANGE</Link>
            </td>
            <td>
              The date is under {F.minTenorHours} hour or over {F.maxTenorDays} days away: move it
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        If the schedule must be all or nothing, exit the rows that did lock (see{" "}
        <Link href="/guides/exit-early">Exit a lock early</Link>). That has a cost, so ask the
        customer first.
      </p>
    </>
  ),
  "exit-early": () => (
    <>
      <p>
        An active lock can be cancelled at any time before maturity, at a price Certa signs. From
        maturity it can only settle. First see where the lock stands against the market, then get
        the price, then cancel.
      </p>
      <h2>1. Compare the lock with the market</h2>
      <Code>{guideSample("exit-early", "preview")}</Code>
      <p>
        <code>GET /v1/locks/{"{id}"}/preview</code> is read-only. For the <code>marketRate</code>{" "}
        you pass, it returns <code>valueAtMarket</code>, what the delivered amount would buy at that
        rate, and <code>gainVsMarket</code>, the locked <code>receiveAmount</code> minus that value.
        Negative means the market is better than the lock today.
      </p>
      <h2>2. Get the price</h2>
      <Code>{guideSample("exit-early", "price")}</Code>
      <p>
        <code>POST /v1/locks/{"{id}"}/cancel</code> with <code>previewOnly: true</code> returns the
        price and nothing to sign. The price is:
      </p>
      <ul>
        <li>
          <strong>cost</strong>: how much better the locked terms are than today&apos;s forward rate
          to the same maturity (never below zero), plus the cost of unwinding the hedge (venue fee
          and slippage). It is never negative: if the market has moved in the customer&apos;s
          favour, the cost is the unwind alone.
        </li>
        <li>
          <strong>From the deposit first.</strong> The deposit pays up to its whole amount;{" "}
          <code>refund</code> is what is left of it, returned to the customer.
        </li>
        <li>
          <strong>From the customer&apos;s wallet</strong>: <code>extraDue</code>, only when the
          cost is larger than the deposit.
        </li>
        <li>
          The fee ({F.fee}) paid when the lock was created is not refunded. The cost goes to the
          pool, which bears the hedge unwind.
        </li>
      </ul>
      <h2>3. Cancel</h2>
      <Code>{guideSample("exit-early", "cancel")}</Code>
      <p>
        Without <code>previewOnly</code>, the call signs a new price for this lock (its cost, a
        30-second expiry and a nonce) and returns the transactions that use it: an approval for{" "}
        <code>extraDue</code> if there is one, then <code>cancelLock</code>. LockManager checks the
        signature, takes the cost from the deposit and then from the wallet, and returns the{" "}
        <code>refund</code>. Send them before <code>expiresAt</code>, or ask for a new price. In the
        sandbox, <code>execution: &quot;managed&quot;</code> sends them for you. When the chain
        confirms it, the lock is <code>cancelled</code> and you receive <code>lock.cancelled</code>.
      </p>
      <h2>Errors</h2>
      <ul>
        <li>
          <Link href="/errors#wrong_state">WRONG_STATE</Link>: the lock is not active, or it has
          reached maturity and settles instead.
        </li>
        <li>
          <Link href="/errors#insufficient_liquidity">INSUFFICIENT_LIQUIDITY</Link>: the hedge venue
          cannot take the unwind now. Retry later.
        </li>
        <li>
          <Link href="/errors#stale_price">STALE_PRICE</Link> or{" "}
          <Link href="/errors#feeds_disagree">FEEDS_DISAGREE</Link>: no safe price right now. Retry
          in a few seconds.
        </li>
      </ul>
      <p>
        To see a costly exit in the sandbox, move the market against the lock first (see{" "}
        <Link href="/guides/sandbox-testing">Test every outcome in the sandbox</Link>).
      </p>
    </>
  ),
};

export default async function Guide({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const g = GUIDES.find((x) => x.slug === slug);
  if (!g) notFound();
  return (
    <article className="prose-docs max-w-3xl">
      <p className="text-sm">
        <Link href="/guides">Guides</Link>
      </p>
      <h1 className="text-4xl font-normal tracking-[-0.035em]">{g.title}</h1>
      {BODY[g.slug]()}
    </article>
  );
}
