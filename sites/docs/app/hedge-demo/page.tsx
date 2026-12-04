import type { Metadata } from "next";
import Link from "next/link";
import { HedgeChart } from "../../components/hedge-chart";
import { PRODUCT, SANDBOX_API_CONFIGURED, SANDBOX_API_URL } from "../../lib/site";

export const metadata: Metadata = {
  title: "Hedge demo",
  description: `How ${PRODUCT} hedges a lock: the lock's P&L and the hedge's mirror each other, and the net lands on the margin the quote priced in.`,
};
export const dynamic = "force-static";

export default function HedgeDemo() {
  return (
    <article className="prose-docs max-w-4xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Hedge demo</h1>
      <p>
        When your customer locks a rate, {PRODUCT}&apos;s pool takes the other side of the trade and
        hedges it at once on a perpetual futures venue. If EUR moves, the lock loses what the hedge
        gains, or the other way round. What {PRODUCT} keeps is the margin the quote priced in: the
        fee and the spread to the fair forward rate, less the hedging cost it allowed for.
      </p>
      <p>
        Below, each lock is quoted, hedged, carried to settlement through an EUR move (up 10%, down
        10%, flat, and a sudden 20% jump), and settled. The orange line is the lock, the blue dashed
        line the hedge, the white line the net. The target is a net within ±0.05% of the notional of
        the priced margin.
      </p>
      <HedgeChart apiUrl={SANDBOX_API_URL} configured={SANDBOX_API_CONFIGURED} />
      <h2 id="how">How it is measured</h2>
      <ul>
        <li>
          The lock is marked as the pool sees it at settlement: it pays out the locked EURC for the
          customer&apos;s USDC. The hedge is the lock&apos;s own slice of the hedger&apos;s
          position, opened and closed at the venue&apos;s fills.
        </li>
        <li>
          Venue fees are charged on each fill (open and close); funding accrues while the hedge is
          open.
        </li>
        <li>
          The quote is priced off what the hedge can lock: the spot rate carried at the venue&apos;s
          funding rate, less the venue fee on both fills, slippage and the risk buffer. The hedge
          holds the lock&apos;s EURC, so lock and hedge together keep the priced margin at any
          tenor: the same four scenarios land within 0.1 bps of it at 1, 30 and 180 days.
        </li>
      </ul>
      <p>
        In the sandbox you can watch it yourself: <code>GET /v1/sandbox/market</code> shows the
        simulated market, <code>GET /v1/sandbox/hedge</code> the hedger&apos;s orders, and{" "}
        <code>GET /v1/sandbox/hedge/report?lock=…</code> any lock&apos;s result. See the{" "}
        <Link href="/reference">API reference</Link>.
      </p>
    </article>
  );
}
