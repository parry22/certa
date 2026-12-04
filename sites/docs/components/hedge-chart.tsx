"use client";

import { useEffect, useId, useState } from "react";
import {
  HEDGE_DEMO_LABEL,
  fromCommitted,
  fromLive,
  polyline,
  shouldFetchLive,
  signedPct,
  usdc,
  yBound,
  type ChartData,
  type ChartScenario,
} from "../lib/hedge-demo";
import committedJson from "../lib/hedge-demo.json";

const W = 320;
const H = 180;
const PAD = { left: 44, right: 8, top: 8, bottom: 28 };

/** Each series differs by colour and by line pattern, so it reads without colour too. */
const SERIES = [
  { key: "lock", name: "Lock P&L", stroke: "oklch(0.75 0.15 55)", dash: undefined, width: 2 },
  { key: "hedge", name: "Hedge P&L", stroke: "oklch(0.76 0.12 235)", dash: "6 4", width: 2 },
  { key: "net", name: "Net", stroke: "#ffffff", dash: undefined, width: 3 },
] as const;

function ScenarioChart({ s, bound }: { s: ChartScenario; bound: number }) {
  const id = useId();
  const last = s.points.at(-1);
  const priced =
    s.pricedMinor === null ? "" : `, against a priced margin of ${usdc(s.pricedMinor)} USDC`;
  const desc = last
    ? `Over the lock's life the lock's P&L ends at ${signedPct(last.lock, 1)} of the notional and the hedge's at ${signedPct(last.hedge, 1)}: they mirror each other. The net stays near zero and ends at ${signedPct(last.net)} (${usdc(s.netMinor)} USDC${priced}).`
    : "No points.";
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + ih / 2 - (v / bound) * (ih / 2);
  return (
    <figure className="rounded-lg border border-line bg-surface p-4">
      <figcaption className="mb-2 flex items-baseline justify-between gap-2">
        <span className="font-medium">{s.label}</span>
        <span
          className={
            s.pass === true
              ? "text-positive text-sm"
              : s.pass === false
                ? "text-negative text-sm"
                : "text-ink-muted text-sm"
          }
        >
          {s.pass === true ? "Pass" : s.pass === false ? "Fail" : "Open"}
          {s.deviationBps !== null ? ` · ${s.deviationBps.toFixed(2)} bps` : ""}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-labelledby={`${id}-t ${id}-d`}
      >
        <title id={`${id}-t`}>{`${s.label}: lock, hedge and net P&L as % of notional`}</title>
        <desc id={`${id}-d`}>{desc}</desc>
        {[-bound, -bound / 2, 0, bound / 2, bound].map((v) => (
          <g key={v}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(v)}
              y2={y(v)}
              stroke="currentColor"
              strokeOpacity={v === 0 ? 0.45 : 0.15}
            />
            <text
              x={PAD.left - 6}
              y={y(v) + 4}
              textAnchor="end"
              fontSize="10"
              fill="currentColor"
              opacity="0.8"
            >
              {v === 0 ? "0%" : signedPct(v, 0)}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={H - 8} fontSize="10" fill="currentColor" opacity="0.8">
          lock opens
        </text>
        <text
          x={W - PAD.right}
          y={H - 8}
          fontSize="10"
          textAnchor="end"
          fill="currentColor"
          opacity="0.8"
        >
          settlement
        </text>
        <g transform={`translate(${PAD.left} ${PAD.top})`}>
          {SERIES.map((ser) => (
            <polyline
              key={ser.key}
              points={polyline(s.points, ser.key, iw, ih, bound)}
              fill="none"
              stroke={ser.stroke}
              strokeWidth={ser.width}
              strokeDasharray={ser.dash}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
        </g>
      </svg>
    </figure>
  );
}

function Legend() {
  return (
    <ul className="!list-none !p-0 !m-0 flex flex-wrap gap-x-6 gap-y-1 text-sm" aria-label="Legend">
      {SERIES.map((s) => (
        <li key={s.key} className="flex items-center gap-2">
          <svg width="28" height="10" aria-hidden="true">
            <line
              x1="0"
              x2="28"
              y1="5"
              y2="5"
              stroke={s.stroke}
              strokeWidth={s.width}
              strokeDasharray={s.dash}
            />
          </svg>
          {s.name}
        </li>
      ))}
    </ul>
  );
}

function ResultsTable({ data }: { data: ChartData }) {
  return (
    <div className="overflow-x-auto">
      <table>
        <caption className="sr-only">
          Each scenario&apos;s result in USDC: the lock, its hedge, venue fees and funding, the net,
          and the margin the quote priced in.
        </caption>
        <thead>
          <tr>
            <th scope="col">Scenario</th>
            <th scope="col">Lock P&amp;L</th>
            <th scope="col">Hedge P&amp;L</th>
            <th scope="col">Venue fees + funding</th>
            <th scope="col">Net</th>
            <th scope="col">Priced margin</th>
            <th scope="col">Net − priced</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody className="font-mono text-[13px]">
          {data.scenarios.map((s) => (
            <tr key={s.name}>
              <th scope="row" className="font-sans font-normal">
                {s.label}
              </th>
              <td>{usdc(s.lockMinor)}</td>
              <td>{usdc(s.hedgeMinor)}</td>
              <td>{usdc(s.venueFeesMinor + s.fundingMinor)}</td>
              <td>{usdc(s.netMinor)}</td>
              <td>{s.pricedMinor === null ? "–" : usdc(s.pricedMinor)}</td>
              <td>{s.deviationBps === null ? "–" : `${s.deviationBps.toFixed(2)} bps`}</td>
              <td>{s.pass === true ? "Pass" : s.pass === false ? "Fail" : "Open"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The four scenarios' charts. Starts with the committed run, then shows the sandbox's own demo
 * locks (GET /v1/sandbox/hedge/report) when a whole run of them has settled.
 */
export function HedgeChart({ apiUrl, configured }: { apiUrl: string; configured: boolean }) {
  const [data, setData] = useState<ChartData>(() => fromCommitted(committedJson));
  // Set when the sandbox was asked and gave no settled run: the committed run stays, quietly.
  const [unreachable, setUnreachable] = useState(false);
  useEffect(() => {
    if (!shouldFetchLive(apiUrl, window.location, configured)) return;
    const ctl = new AbortController();
    fetch(`${apiUrl}/v1/sandbox/hedge/report?limit=20`, {
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(8_000)]),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const live = j ? fromLive(j) : null;
        if (live) setData(live);
        else setUnreachable(true);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setUnreachable(true);
      });
    return () => ctl.abort();
  }, [apiUrl, configured]);

  const bound = yBound(data.scenarios);
  const notional = usdc(data.notionalMinor, 2);
  const hours = data.tenorSeconds / 3600;
  return (
    <section aria-labelledby="hedge-results" className="not-prose">
      <p className="mb-4 rounded-md border border-line-strong px-3 py-2 text-sm" role="note">
        {HEDGE_DEMO_LABEL}
      </p>
      <h2 id="hedge-results" className="mb-1 text-2xl font-normal tracking-[-0.025em]">
        {data.allPass ? "Every scenario lands on its priced margin" : "Results"}
      </h2>
      <p className="mb-4 text-sm text-ink-muted" aria-live="polite">
        {data.source === "live"
          ? `The sandbox's latest demo run: ${notional} USDC locks, settled ${data.generatedAt.slice(0, 16).replace("T", " ")} UTC.`
          : `${unreachable ? "The sandbox's live run is not available right now: showing" : "Showing"} the committed run (${data.mode === "memory" ? "in memory, the real quote engine and hedger" : "against the sandbox API"}) of ${data.generatedAt.slice(0, 10)}: ${notional} USDC locks of ${hours >= 24 ? `${hours / 24} day` : `${hours} hour`}${hours === 24 || hours === 1 ? "" : "s"}, EUR/USD ${data.eurUsd} (${data.priceSource}), venue fee ${data.venueFeeBps} bps a fill.`}{" "}
        Target: net within ±{(data.toleranceBps / 100).toFixed(2)}% of the notional of the priced
        margin.
      </p>
      <Legend />
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {data.scenarios.map((s) => (
          <ScenarioChart key={s.name} s={s} bound={bound} />
        ))}
      </div>
      <h2 className="mt-8 mb-2 text-xl font-normal tracking-[-0.025em]">The numbers, in USDC</h2>
      <ResultsTable data={data} />
    </section>
  );
}
