import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Code } from "../../../components/code";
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
