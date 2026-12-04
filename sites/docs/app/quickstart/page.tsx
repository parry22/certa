import type { Metadata } from "next";
import Link from "next/link";
import { CodeTabs } from "../../components/code-tabs";
import { quickstartSamples } from "../../lib/content";
import { PRODUCT, SANDBOX_API_URL } from "../../lib/site";

export const metadata: Metadata = { title: "Quickstart" };
export const dynamic = "force-static";

export default function Quickstart() {
  const s = quickstartSamples();
  return (
    <article className="prose-docs max-w-3xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Quickstart</h1>
      <p>
        In about ten minutes: a customer, test funds, a guaranteed rate for 3 USDC, a lock,
        settlement, and the <code>lock.settled</code> event. Everything runs in the sandbox, with
        test funds.
      </p>
      <h2>1. Get a key</h2>
      <p>
        <Link href="/signup">Get a sandbox key</Link>, then set two variables:
      </p>
      <pre className="code">
        <code>{`export WEAVEOS_API_URL=${SANDBOX_API_URL}\nexport WEAVEOS_API_KEY=sk_test_…`}</code>
      </pre>
      <h2>2. Run the whole flow</h2>
      <p>
        Each sample does the same steps. The sandbox holds a test wallet for the customer (managed
        execution), so you sign nothing. Time travel moves the lock to maturity, so you do not wait
        an hour.
      </p>
      <CodeTabs
        label="Quickstart language"
        tabs={[
          { id: "curl", label: "curl", code: s.curl },
          { id: "typescript", label: "TypeScript", code: s.typescript },
          { id: "python", label: "Python", code: s.python },
        ]}
      />
      <h3>Install</h3>
      <ul>
        <li>
          TypeScript: <code>npm install @weaveos/sdk</code>, save the sample as{" "}
          <code>quickstart.mts</code> (the <code>.mts</code> extension runs it as an ES module,
          which top-level <code>await</code> needs), then <code>npx tsx quickstart.mts</code>
        </li>
        <li>
          Python: <code>pip install weaveos</code>, then <code>python quickstart.py</code>
        </li>
        <li>
          curl: needs <code>curl</code> and <code>jq</code>; run <code>sh quickstart.sh</code>
        </li>
      </ul>
      <p>
        The faucet funds each organisation once per 24 hours. A second run with the same key stops
        at the faucet with <code>429 RATE_LIMITED</code>: get a new sandbox key, or change the
        sample to reuse the customer the first run funded.
      </p>
      <h2>What happened</h2>
      <ol>
        <li>The customer passed sandbox KYB, which approves in about 5 seconds.</li>
        <li>
          The faucet sent test USDC to the customer&apos;s wallet (5 USDC in the hosted sandbox).
        </li>
        <li>
          The quote fixed the EURC the customer will receive. It is firm for 30 seconds; the lock
          made from it holds that amount until maturity.
        </li>
        <li>
          Creating the lock took a 5% deposit and the fee. With managed execution the lock is{" "}
          <code>active</code> as soon as its transaction is confirmed on Arc (its{" "}
          <code>confirmedAt</code>, a second or two); time travel and settle may take a few seconds
          more while the sandbox indexes it.
        </li>
        <li>
          Settlement took the 3 USDC, paid the EURC, and returned the deposit. If the sandbox&apos;s
          Settlement is ever short of EURC, the lock still settles and the EURC is owed to the
          wallet: the sandbox claims it for {PRODUCT}-held wallets within a few minutes, and your
          own wallet claims it with <code>Settlement.claim(token)</code>.
        </li>
        <li>
          The sample waited for <code>lock.settled</code> by polling <code>GET /v1/events</code>. In
          production you receive it by webhook: see{" "}
          <Link href="/guides/webhooks">Handle webhooks safely</Link>.
        </li>
      </ol>
      <h2>Next</h2>
      <ul>
        <li>
          <Link href="/concepts">Concepts</Link>: deposits, tenors, cancellations, defaults.
        </li>
        <li>
          <Link href="/guides/lock-an-invoice">Lock the rate for an invoice</Link> with the
          customer&apos;s own wallet.
        </li>
      </ul>
    </article>
  );
}
