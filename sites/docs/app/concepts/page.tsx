import type { Metadata } from "next";
import Link from "next/link";
import { Timeline } from "../../components/timeline";
import { FACTS as F } from "../../lib/facts";
import { PRODUCT } from "../../lib/site";

export const metadata: Metadata = { title: "Concepts" };
export const dynamic = "force-static";

const SECTIONS = [
  ["lock", "Lock"],
  ["deposits", "Deposits"],
  ["tenors", "Tenors"],
  ["settlement", "Settlement"],
  ["cancellations", "Cancellations"],
  ["defaults", "Defaults"],
  ["limits", "Limits"],
  ["sandbox-vs-live", "Sandbox and live"],
  ["keys-and-sign-in", "Keys and sign-in"],
] as const;

export default function Concepts() {
  return (
    <article className="prose-docs max-w-3xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Concepts</h1>
      <nav aria-label="On this page">
        <ul className="!list-none !p-0 flex flex-wrap gap-x-4 text-sm">
          {SECTIONS.map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`}>{label}</a>
            </li>
          ))}
        </ul>
      </nav>

      <h2 id="lock">Lock</h2>
      <p>
        A lock fixes the amount your customer receives for one payment due later. You ask for a{" "}
        <strong>quote</strong> (the rate, the amounts, the fee and the deposit; firm for{" "}
        {F.quoteTtlSeconds} seconds), then create a <strong>lock</strong> from it. The lock is
        on-chain on Arc. At maturity the customer delivers one currency and receives exactly the
        locked amount of the other.
      </p>
      <Timeline
        title="A lock's life: quote, lock, maturity, settled"
        marks={[
          { at: 0, label: "Quote", sub: `firm ${F.quoteTtlSeconds} s` },
          { at: 0.33, label: "Lock", sub: "pending, then active" },
          { at: 0.67, label: "Maturity", sub: "deliver and receive" },
          { at: 1, label: "Settled", sub: "deposit back" },
        ]}
      />
      <p>
        Statuses: <code>pending</code> (transactions sent), <code>active</code>,{" "}
        <code>settled</code>, <code>cancelled</code>, <code>defaulted</code>, <code>expired</code>{" "}
        (the lock transactions never landed). Each change is an event and a webhook.
      </p>

      <h2 id="deposits">Deposits</h2>
      <p>
        Creating a lock takes a deposit of {F.deposit} of the USDC amount, plus the fee ({F.fee} by
        default) and any partner markup. The deposit sits in escrow on-chain. It comes back at
        settlement, pays a cancellation, or is kept if the customer defaults. If the market moves
        far against the lock, you get a <code>deposit.low</code> event.
      </p>
      <Timeline
        title="Where the deposit goes: escrow, then back to the customer, to a cancellation, or to the pool on default"
        span={[0.1, 0.55, `held in escrow (${F.deposit})`]}
        marks={[
          { at: 0.1, label: "Lock", sub: "deposit taken" },
          { at: 0.55, label: "Settle", sub: "deposit returned" },
          { at: 0.95, label: "Or default", sub: "deposit kept", tone: "negative" },
        ]}
      />

      <h2 id="tenors">Tenors</h2>
      <p>
        The tenor is the time from the quote to maturity: from {F.minTenorHours} hour up to{" "}
        {F.maxTenorDays} days. Send <code>tenorSeconds</code> or an exact <code>maturity</code>, not
        both. Short tenors cover intraday and weekend payments; long ones cover invoices and payroll
        months ahead.
      </p>
      <Timeline
        title={`Tenors run from ${F.minTenorHours} hour to ${F.maxTenorDays} days`}
        span={[0.2, 1, "allowed maturities"]}
        marks={[
          { at: 0, label: "Now", tone: "muted" },
          { at: 0.2, label: `${F.minTenorHours} h`, sub: "shortest" },
          { at: 1, label: `${F.maxTenorDays} d`, sub: "longest" },
        ]}
      />

      <h2 id="settlement">Settlement</h2>
      <p>
        From maturity, the lock can settle: the customer&apos;s wallet delivers the agreed amount
        and the receiver gets exactly the locked amount. The payout never depends on the market at
        settlement. Call <code>POST /v1/locks/{"{id}"}/settle</code>, or let the keeper settle it
        once the customer has approved the delivery. Pausing the system never stops settlement.
      </p>
      <Timeline
        title="Settlement: from maturity, delivery in, locked amount out"
        span={[0.5, 1, "settles any time from maturity"]}
        marks={[
          { at: 0.5, label: "Maturity" },
          { at: 0.75, label: "Settle", sub: "delivery in, payout out" },
        ]}
      />

      <h2 id="cancellations">Cancellations</h2>
      <p>
        Before maturity, the customer can cancel. The price is what it costs to unwind the lock at
        today&apos;s market: it comes out of the deposit first, any rest of the deposit is returned,
        and a cost above the deposit is charged to the customer. Preview it with{" "}
        <code>previewOnly: true</code>. A lock cannot be cancelled at or after maturity.
      </p>
      <Timeline
        title="Cancellation is possible from lock until maturity"
        span={[0.15, 0.85, "can cancel"]}
        marks={[
          { at: 0.15, label: "Lock" },
          { at: 0.85, label: "Maturity", sub: "no more cancels" },
        ]}
      />

      <h2 id="defaults">Defaults</h2>
      <p>
        If the customer has not delivered {F.graceHours} hours after maturity, the lock defaults:
        the deposit goes to the pool and the lock closes as <code>defaulted</code>. A customer who
        delivers is never defaulted. You get <code>lock.maturing</code> before maturity so you can
        remind them.
      </p>
      <Timeline
        title={`Default: no delivery ${F.graceHours} hours after maturity`}
        span={[0.3, 0.65, `grace: ${F.graceHours} h`]}
        marks={[
          { at: 0.3, label: "Maturity" },
          { at: 0.65, label: "Grace ends" },
          { at: 0.95, label: "Defaulted", sub: "deposit kept", tone: "negative" },
        ]}
      />

      <h2 id="limits">Limits</h2>
      <p>
        Each lock can be up to {F.maxPerLock}, and each customer can hold up to {F.maxPerCustomer}{" "}
        of open locks. Your organisation and the pool have limits too. A lock over a limit is
        refused with <Link href="/errors#limit_exceeded">LIMIT_EXCEEDED</Link>;{" "}
        <code>GET /v1/limits</code> shows the room left. Quoting is limited to {F.quotesPerMinute}{" "}
        quotes a minute per key.
      </p>
      <Timeline
        title={`Per-customer room: up to ${F.maxPerCustomer} of open locks`}
        span={[0, 0.6, "used"]}
        marks={[
          { at: 0, label: "$0", tone: "muted" },
          { at: 0.6, label: "Open locks" },
          { at: 1, label: F.maxPerCustomer, sub: "per customer" },
        ]}
      />

      <h2 id="sandbox-vs-live">Sandbox and live</h2>
      <p>
        <code>sk_test_</code> keys use the sandbox: Arc testnet, test tokens, a faucet, instant KYB,
        managed wallets and the sandbox tools (move time forward, move the market, expire a quote).{" "}
        <code>sk_live_</code> keys use Arc mainnet with real funds and are not available yet. Test
        and live objects never mix.
      </p>
      <Timeline
        title="Build in the sandbox, then switch keys to go live"
        marks={[
          { at: 0.1, label: "sk_test_", sub: "Arc testnet" },
          { at: 0.9, label: "sk_live_", sub: "Arc mainnet (later)", tone: "muted" },
        ]}
      />

      <h2 id="keys-and-sign-in">Keys and sign-in</h2>
      <p>
        Your servers call the API with an API key: <code>Authorization: Bearer sk_test_…</code>. Get
        your first one from <Link href="/signup">sandbox sign-up</Link>. A key holds scopes (
        <code>read</code>, <code>quote</code>, <code>lock</code>, <code>admin</code>) and works only
        in its own mode.
      </p>
      <p>
        People sign in to {PRODUCT}&apos;s apps (Runway Lock and the partner dashboard) with Google.
        The app runs Google&apos;s sign-in on its server and sends the ID token to{" "}
        <code>POST /v1/auth/google</code>, which checks Google&apos;s signature and returns a
        session cookie. A signed-in owner or admin can create, list and revoke the
        organisation&apos;s keys (<code>/v1/api-keys</code>), choosing the organisation with the{" "}
        <code>Certa-Organisation</code> header. A key can never create or list keys, so a leaked key
        cannot mint more. Revoke it in the partner dashboard and it stops working at once.
      </p>
    </article>
  );
}
