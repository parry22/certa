"use client";

import { useState, type ReactNode } from "react";
import { CONTRACTS, LOCK_ONE as L, short, txUrl, utc } from "../lib/testnet";

function Tx({ hash }: { hash: string }) {
  return (
    <a href={txUrl(hash)} target="_blank" rel="noreferrer">
      {short(hash, 10, 6)}
    </a>
  );
}

const STAGES: { name: string; clause: string; fragment: () => ReactNode }[] = [
  {
    name: "Onboard",
    clause: "First, onboard once",
    fragment: () => (
      <>
        <div className="frag__head">
          <strong>KYB approved</strong>
          <span className="status">On-chain allowlist</span>
        </div>
        <dl className="terms">
          <dt>Customer</dt>
          <dd>{short(L.customer)}</dd>
          <dt>Contract</dt>
          <dd>LockManager {short(CONTRACTS.LockManager)}</dd>
          <dt>Transaction</dt>
          <dd>
            <Tx hash={L.kyb.tx} />
          </dd>
        </dl>
      </>
    ),
  },
  {
    name: "Quote",
    clause: "Then, a signed quote",
    fragment: () => (
      <>
        <div className="frag__head">
          <strong>Quote · EIP-712</strong>
          <span className="status">Valid 30 s</span>
        </div>
        <dl className="terms">
          <dt>Sell</dt>
          <dd>5.00 USDC</dd>
          <dt>Receive, guaranteed</dt>
          <dd>4.59 EURC</dd>
          <dt>Rate</dt>
          <dd>0.918000</dd>
          <dt>Signature</dt>
          <dd>{short(L.signature, 10, 6)}</dd>
        </dl>
      </>
    ),
  },
  {
    name: "Lock",
    clause: "Lock in one transaction",
    fragment: () => (
      <>
        <div className="frag__head">
          <strong>Lock 1</strong>
          <span className="status">Active</span>
        </div>
        <dl className="terms">
          <dt>Deposit in escrow</dt>
          <dd>0.25 USDC</dd>
          <dt>Pool capital reserved</dt>
          <dd>0.50 USDC</dd>
          <dt>Matures</dt>
          <dd>{utc(L.maturity)}</dd>
          <dt>Transaction</dt>
          <dd>
            <Tx hash={L.created.tx} />
          </dd>
        </dl>
      </>
    ),
  },
  {
    name: "Settle",
    clause: "Settle the exact amount",
    fragment: () => (
      <>
        <div className="frag__head">
          <strong>Settlement · Lock 1</strong>
          <span className="status">Settled</span>
        </div>
        <dl className="terms">
          <dt>Locked</dt>
          <dd>4.59 EURC</dd>
          <dt>Paid</dt>
          <dd>4.59 EURC</dd>
          <dt>Difference</dt>
          <dd>0.00</dd>
          <dt>Transaction</dt>
          <dd>
            <Tx hash={L.settled.tx} />
          </dd>
        </dl>
      </>
    ),
  },
];

/** How it works: one slider drives the clause on the left and the product state on the right. */
export function Stages() {
  const [i, setI] = useState(0);
  const stage = STAGES[i]!;
  const Fragment = stage.fragment;
  return (
    <section id="how-it-works" className="stages" aria-labelledby="stage-clause">
      <div className="stages__clause">
        <h2 id="stage-clause" key={stage.clause} className="stages__title">
          {stage.clause}
        </h2>
      </div>
      <div className="stages__field">
        <div key={stage.name} className="frag" data-ui>
          <Fragment />
        </div>
      </div>
      <div className="stages__control">
        <div
          className="stages__range"
          style={{ ["--p" as string]: `${(i / (STAGES.length - 1)) * 100}%` }}
        >
          <span className="stages__track" aria-hidden="true" />
          <span className="stages__fill" aria-hidden="true" />
          <input
            type="range"
            min={0}
            max={STAGES.length - 1}
            step={1}
            value={i}
            onChange={(e) => setI(Number(e.target.value))}
            aria-label="Stage"
            aria-valuetext={stage.name}
          />
        </div>
        <div className="stages__names">
          {STAGES.map((s, n) => (
            <button key={s.name} type="button" aria-pressed={n === i} onClick={() => setI(n)}>
              {s.name}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
