"use client";

import { useState } from "react";

interface Command {
  name: string;
  key: string;
  line: string;
  planned?: boolean;
}

const COMMANDS: Command[] = [
  {
    name: "Lock a payable",
    key: "P",
    line: "Fix the euros you will pay: payroll, vendors, rent. 7 to 365 days.",
  },
  {
    name: "Lock a receivable",
    key: "R",
    line: "Invoice in USDC, know the euros you will receive on the day.",
  },
  {
    name: "Hedge the weekend",
    key: "W",
    line: "Pay out the moment USDC lands and hold the rate from one hour to Monday’s open.",
    planned: true,
  },
  {
    name: "Lock a schedule",
    key: "S",
    line: "Every payroll month or loan repayment, each date its own lock.",
    planned: true,
  },
  {
    name: "Quote by API",
    key: "A",
    line: "Quote, lock and settle are three calls; amounts are integer minor units.",
  },
  {
    name: "Add your markup",
    key: "M",
    line: "Platforms add 0–5% per quote and are paid in USDC when the lock is created.",
  },
  {
    name: "Track exposure",
    key: "E",
    line: "What you hold, what you owe and when, across every open lock.",
    planned: true,
  },
  {
    name: "Settle on-chain",
    key: "O",
    line: "Exact payout on Arc, any day of the week, with a hash for every step.",
  },
];

/** Capabilities as the product's own command menu, scaled up until it is the section. */
export function Commands() {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const shown = COMMANDS.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  const active = shown[Math.min(sel, shown.length - 1)];
  return (
    <section
      id="capabilities"
      className="section wrap commands"
      data-ui
      aria-labelledby="cmd-title"
    >
      <h2 id="cmd-title" className="sr-only">
        Capabilities
      </h2>
      <input
        className="commands__search"
        placeholder="Find a capability"
        aria-label="Find a capability"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setSel(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setSel((s) => Math.min(s + 1, shown.length - 1));
          if (e.key === "ArrowUp") setSel((s) => Math.max(s - 1, 0));
        }}
      />
      <ul className="commands__list" role="listbox" aria-label="Capabilities">
        {shown.map((c, n) => (
          <li
            key={c.name}
            role="option"
            aria-selected={c === active}
            tabIndex={0}
            onMouseEnter={() => setSel(n)}
            onFocus={() => setSel(n)}
            onClick={() => setSel(n)}
          >
            <span className="commands__name">
              {c.name}
              {c.planned ? <em> · planned</em> : null}
            </span>
            <kbd>{c.key}</kbd>
            {c === active ? <span className="commands__line">{c.line}</span> : null}
          </li>
        ))}
        {shown.length === 0 ? (
          <li className="commands__empty">Nothing matches. Book a demo and ask.</li>
        ) : null}
      </ul>
    </section>
  );
}
