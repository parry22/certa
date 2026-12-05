"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { formatMoney, fromMinorString, parseMoney, type Money } from "@certa/money";
import {
  chartGeometry,
  DEFAULT_RANGE,
  hedgeView,
  nearestIndex,
  RANGES,
  rangeOf,
  withTick,
  type ChartBox,
  type MarketSeries,
  type PricePoint,
  type RangeKey,
} from "../lib/live-market";
import { runwayNewLockHref } from "../lib/links";
import { TrackedLink } from "./tracked-link";

const AMOUNTS = ["10000", "50000", "100000"] as const;
const DEFAULT_AMOUNT = "100000";
const POLL_MS = 5_000;
const HEIGHT = 320;
const BOX: Omit<ChartBox, "width"> = { height: HEIGHT, top: 18, right: 92, bottom: 30, left: 8 };

/** A lock the visitor made: when, and at what price (it stays put when the window slides). */
interface Lock {
  t: number;
  price: string;
}

const eurc = (minor: bigint) => formatMoney(fromMinorString(minor.toString(), "EURC"));
const signed = (minor: bigint) =>
  `${minor > 0n ? "+" : minor < 0n ? "−" : ""}${eurc(minor < 0n ? -minor : minor)}`;

function timeLabel(t: number, range: RangeKey): string {
  const d = new Date(t);
  return range === "1h" || range === "24h"
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
        (range === "7d" ? ` ${d.toLocaleTimeString(undefined, { hour: "2-digit" })}` : "");
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
}

/** Eases a number towards its target, so live figures roll instead of jumping. */
function useRolling(target: bigint): bigint {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = target;
      setShown(target);
      return;
    }
    const t0 = performance.now();
    const d = Number(target - start);
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 650);
      const e = 1 - (1 - k) ** 3;
      const v = start + BigInt(Math.round(d * e));
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return shown;
}

/**
 * The home page's live hedge: real EURC/USDC prices from Coinbase, the chosen amount's value
 * unhedged, and a lock that holds it flat. Visitors scrub the chart, lock at any moment of the
 * window or at the live price, and watch the gap between the two move as new trades arrive.
 */
export function LiveHedge() {
  const id = useId();
  const [rangeKey, setRangeKey] = useState<RangeKey>(DEFAULT_RANGE);
  const range = rangeOf(rangeKey)!;
  const [amountText, setAmountText] = useState<string>(DEFAULT_AMOUNT);
  const amount: Money = useMemo(() => parseMoney(amountText, "USDC"), [amountText]);
  const [series, setSeries] = useState<MarketSeries | null>(null);
  const [failed, setFailed] = useState(false);
  const [lock, setLock] = useState<Lock | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  // Size the chart to its column.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e!.contentRect.width)));
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => setVisible(Boolean(e?.isIntersecting)), {
      rootMargin: "200px",
    });
    io.observe(el);
    return () => {
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  // The window's prices, again whenever the range changes.
  useEffect(() => {
    const ctrl = new AbortController();
    setFailed(false);
    fetch(`/api/market?range=${rangeKey}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<MarketSeries>) : Promise.reject()))
      .then((s) => {
        if (s.points.length < 2) throw new Error("too few points");
        setSeries(s);
        setLock(null);
        setHover(null);
        setUpdatedAt(Date.now());
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
  }, [rangeKey]);

  // New trades while the chart is on screen and the tab is open.
  const live = series?.live ?? false;
  useEffect(() => {
    if (!live || !visible) return;
    let stopped = false;
    const poll = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/market?live=1");
        if (!r.ok || stopped) return;
        const { tick } = (await r.json()) as { tick: PricePoint | null };
        if (!tick || stopped) return;
        setUpdatedAt(Date.now());
        setSeries((s) => (s ? { ...s, points: withTick(s.points, tick, range.spanMs) } : s));
      } catch {
        // Keep the last prices on screen; the next poll tries again.
      }
    };
    const timer = setInterval(poll, POLL_MS);
    void poll();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [live, visible, range.spanMs]);

  // "Updated 3s ago".
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const points = series?.points ?? [];
  const lockIndex = useMemo(() => {
    if (!lock) return 0;
    const i = points.findIndex((p) => p.t >= lock.t);
    return i === -1 ? points.length - 1 : i;
  }, [lock, points]);

  const view = useMemo(
    () => (points.length >= 2 ? hedgeView(amount, points, lockIndex, lock?.price) : null),
    [amount, points, lockIndex, lock],
  );
  const geo = useMemo(
    () => (view && width > 200 ? chartGeometry(points, view, lockIndex, { ...BOX, width }) : null),
    [view, width, points, lockIndex],
  );

  const nowShown = useRolling(view?.now.minor ?? 0n);
  const diffShown = useRolling(view?.diffMinor ?? 0n);
  const lockedShown = useRolling(view?.locked.minor ?? 0n);

  const lockAt = useCallback(
    (i: number) => {
      const p = points[i];
      if (p) setLock({ t: p.t, price: p.price });
    },
    [points],
  );

  const pointerIndex = (e: PointerEvent<SVGSVGElement> | MouseEvent<SVGSVGElement>) => {
    if (!geo) return null;
    const r = e.currentTarget.getBoundingClientRect();
    return nearestIndex(geo.xy, e.clientX - r.left);
  };

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const last = points.length - 1;
    const cur = hover ?? lockIndex;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowLeft") setHover(Math.max(0, cur - step));
    else if (e.key === "ArrowRight") setHover(Math.min(last, cur + step));
    else if (e.key === "Home") setHover(0);
    else if (e.key === "End") setHover(last);
    else if ((e.key === "Enter" || e.key === " ") && hover !== null) lockAt(hover);
    else if (e.key === "Escape") setHover(null);
    else return;
    e.preventDefault();
  };

  const lockedSince = lock
    ? `since ${timeLabel(lock.t, rangeKey)}`
    : series?.live
      ? `made ${range.since}`
      : "made 30 days ago";
  const head = geo?.xy.at(-1);
  const hoverPoint = hover !== null && geo ? geo.xy[hover] : null;
  const hoverValue = hover !== null && view ? view.values[hover] : null;
  const ahead = (view?.diffMinor ?? 0n) >= 0n;

  // Value tags on the right axis: the lock and the live value, kept apart when close.
  let lockTagY = geo?.lockY ?? 0;
  let nowTagY = head?.y ?? 0;
  if (geo && head && Math.abs(lockTagY - nowTagY) < 22) {
    const mid = (lockTagY + nowTagY) / 2;
    const up = lockTagY <= nowTagY;
    lockTagY = mid + (up ? -11 : 11);
    nowTagY = mid + (up ? 11 : -11);
  }

  return (
    <section
      className="border-t border-white/[0.08] bg-[#0a0a0a] py-24"
      aria-labelledby={`${id}-title`}
    >
      <div className="fyn-wrap">
        <div className="fyn-reveal grid gap-8 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-7">
            <span className="font-mono-ui inline-flex items-center gap-2 text-xs tracking-[0.14em] text-[#808080] uppercase">
              <span className="relative flex h-2 w-2" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-positive/60 motion-reduce:animate-none" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-positive" />
              </span>
              Live market
            </span>
            <h2 id={`${id}-title`} className="fyn-h2 mt-4 text-white">
              Watch a hedge hold
              <span className="block text-[#8c8c8c]">while the market moves</span>
            </h2>
          </div>
          <p className="max-w-md text-[15px] leading-relaxed text-[#8c8c8c] lg:col-span-5">
            Real EURC/USDC trades, updated every few seconds. The bright line is a lock: the payout
            it fixed never moves. Click anywhere on the chart to lock at that moment.
          </p>
        </div>

        <div
          className="fyn-reveal mt-12 rounded-2xl border border-white/[0.09] bg-[#0f0f0f] p-5 sm:p-8"
          style={{ ["--stagger" as string]: 1 }}
        >
          {/* Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Amount"
                value={amountText}
                onChange={setAmountText}
                options={AMOUNTS.map((a) => ({
                  value: a,
                  label: `${Number(a) / 1000}K USDC`,
                }))}
              />
              <Segmented
                label="Window"
                value={rangeKey}
                onChange={(v) => setRangeKey(v as RangeKey)}
                options={RANGES.map((r) => ({ value: r.key, label: r.label }))}
              />
            </div>
            <button
              type="button"
              onClick={() => lockAt(points.length - 1)}
              disabled={points.length < 2}
              className="fyn-pill-light h-10 px-4 text-[13px] disabled:opacity-40"
            >
              <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
                <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" />
                <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" />
              </svg>
              Lock at the live price
            </button>
          </div>

          {/* Figures */}
          <dl className="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-white/[0.08] pt-6 lg:grid-cols-4">
            <Figure label="Locked payout" sub={lockedSince}>
              {view ? eurc(lockedShown) : "—"}
            </Figure>
            <Figure
              label="Unhedged, right now"
              sub={series?.live ? "moves with every trade" : "daily reference rate"}
            >
              {view ? eurc(nowShown) : "—"}
            </Figure>
            <Figure
              label="Lock vs market"
              sub={
                !view
                  ? ""
                  : view.diffMinor === 0n
                    ? "level with the market"
                    : ahead
                      ? "the lock is ahead"
                      : "market ahead, payout still certain"
              }
              tone={!view || view.diffMinor === 0n ? undefined : ahead ? "up" : "down"}
            >
              {view ? signed(diffShown) : "—"}
            </Figure>
            <Figure label="Swing taken off the table" sub="highest minus lowest since the lock">
              {view ? eurc(view.swingMinor) : "—"}
            </Figure>
          </dl>

          {/* Chart */}
          <div ref={wrap} className="relative mt-6" style={{ height: HEIGHT }}>
            {!geo || !view ? (
              <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-white/[0.08] text-[13px] text-[#808080]">
                {failed ? (
                  "The market feed is not answering. Try again in a minute."
                ) : (
                  <span className="inline-flex items-center gap-2">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white/60" />
                    Loading live prices…
                  </span>
                )}
              </div>
            ) : (
              <>
                <svg
                  key={`${rangeKey}`}
                  width={width}
                  height={HEIGHT}
                  className="block cursor-crosshair touch-pan-y outline-none select-none focus-visible:ring-1 focus-visible:ring-white/40 rounded-lg"
                  tabIndex={0}
                  role="img"
                  aria-label={`EURC value of ${formatMoney(amount, { display: "code" })} over the last ${range.label}. Locked at ${eurc(view.locked.minor)}; unhedged now ${eurc(view.now.minor)}; lock vs market ${signed(view.diffMinor)}. Arrow keys move through time, Enter locks there.`}
                  onPointerMove={(e) => setHover(pointerIndex(e))}
                  onPointerLeave={() => setHover(null)}
                  onClick={(e) => {
                    const i = pointerIndex(e);
                    if (i !== null) lockAt(i);
                  }}
                  onKeyDown={onKey}
                  onBlur={() => setHover(null)}
                >
                  <defs>
                    <clipPath id={`${id}-above`}>
                      <rect x="0" y="0" width={width} height={Math.max(0, geo.lockY)} />
                    </clipPath>
                    <clipPath id={`${id}-below`}>
                      <rect
                        x="0"
                        y={geo.lockY}
                        width={width}
                        height={Math.max(0, HEIGHT - geo.lockY)}
                      />
                    </clipPath>
                    <linearGradient id={`${id}-fade`} x1="0" x2="1" y1="0" y2="0">
                      <stop offset="0" stopColor="#fff" stopOpacity="0.25" />
                      <stop offset="1" stopColor="#fff" stopOpacity="0.9" />
                    </linearGradient>
                  </defs>

                  {/* Value grid */}
                  {geo.ticks.map((t) => (
                    <g key={t.minor.toString()}>
                      <line
                        x1={0}
                        x2={width - BOX.right}
                        y1={t.y}
                        y2={t.y}
                        stroke="rgba(255,255,255,0.05)"
                      />
                      <text
                        x={width - BOX.right + 10}
                        y={t.y + 4}
                        className="font-mono-ui"
                        fontSize="10"
                        fill="#5c5c5c"
                      >
                        {eurc(t.minor).replace(/\.\d{2}$/, "")}
                      </text>
                    </g>
                  ))}

                  {/* What the lock protected (below the line) and gave up (above it) */}
                  <path
                    d={geo.gap}
                    clipPath={`url(#${id}-below)`}
                    fill="var(--color-positive)"
                    fillOpacity="0.16"
                    className="fyn-chart-area"
                  />
                  <path
                    d={geo.gap}
                    clipPath={`url(#${id}-above)`}
                    fill="var(--color-negative)"
                    fillOpacity="0.14"
                    className="fyn-chart-area"
                  />

                  {/* Unhedged value */}
                  <path
                    d={geo.line}
                    pathLength={1}
                    fill="none"
                    stroke={`url(#${id}-fade)`}
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                    className="fyn-chart-line"
                  />

                  {/* The lock */}
                  <line
                    x1={geo.lockX}
                    x2={width - BOX.right}
                    y1={geo.lockY}
                    y2={geo.lockY}
                    stroke="#fff"
                    strokeWidth="2"
                    style={{ transition: "y1 300ms, y2 300ms, x1 300ms" }}
                  />
                  {lock ? (
                    <line
                      x1={geo.lockX}
                      x2={geo.lockX}
                      y1={BOX.top}
                      y2={HEIGHT - BOX.bottom}
                      stroke="rgba(255,255,255,0.18)"
                      strokeDasharray="3 4"
                    />
                  ) : null}
                  <circle
                    cx={geo.lockX}
                    cy={geo.lockY}
                    r="5"
                    fill="#0f0f0f"
                    stroke="#fff"
                    strokeWidth="2"
                  />

                  {/* Live head */}
                  {head ? (
                    <>
                      <line
                        x1={head.x}
                        x2={width - BOX.right}
                        y1={head.y}
                        y2={head.y}
                        stroke="rgba(255,255,255,0.3)"
                        strokeDasharray="2 3"
                      />
                      {series?.live ? (
                        <circle
                          cx={head.x}
                          cy={head.y}
                          r="9"
                          fill="#fff"
                          className="fyn-live-pulse"
                        />
                      ) : null}
                      <circle cx={head.x} cy={head.y} r="3.5" fill="#fff" />
                    </>
                  ) : null}

                  {/* Axis tags */}
                  <AxisTag x={width - BOX.right + 6} y={lockTagY} solid>
                    {eurc(view.locked.minor)}
                  </AxisTag>
                  {head ? (
                    <AxisTag x={width - BOX.right + 6} y={nowTagY}>
                      {eurc(view.now.minor)}
                    </AxisTag>
                  ) : null}

                  {/* Scrubbing */}
                  {hoverPoint ? (
                    <>
                      <line
                        x1={hoverPoint.x}
                        x2={hoverPoint.x}
                        y1={BOX.top}
                        y2={HEIGHT - BOX.bottom}
                        stroke="rgba(255,255,255,0.35)"
                      />
                      <circle cx={hoverPoint.x} cy={hoverPoint.y} r="4" fill="#fff" />
                    </>
                  ) : null}

                  {/* Time axis */}
                  {[0, 0.5, 1].map((f) => {
                    const i = Math.round(f * (points.length - 1));
                    const p = geo.xy[i]!;
                    return (
                      <text
                        key={f}
                        x={p.x}
                        y={HEIGHT - 8}
                        textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"}
                        className="font-mono-ui"
                        fontSize="10"
                        fill="#5c5c5c"
                      >
                        {f === 1 && series?.live ? "Now" : timeLabel(points[i]!.t, rangeKey)}
                      </text>
                    );
                  })}
                </svg>

                {hoverPoint && hoverValue && hover !== null ? (
                  <div
                    className="pointer-events-none absolute top-0 z-10 w-52 rounded-lg border border-white/[0.12] bg-[#161616]/95 px-3 py-2.5 text-[12px] shadow-[0_12px_32px_rgba(0,0,0,0.5)] backdrop-blur"
                    style={{
                      left: Math.min(Math.max(0, hoverPoint.x - 104), width - BOX.right - 208),
                    }}
                    aria-hidden="true"
                  >
                    <p className="font-mono-ui text-[10px] tracking-[0.12em] text-[#808080] uppercase">
                      {timeLabel(points[hover]!.t, rangeKey)}
                    </p>
                    <p className="mt-1 flex justify-between text-white">
                      <span className="text-[#8c8c8c]">Unhedged</span>
                      {eurc(hoverValue.minor)}
                    </p>
                    {hover >= lockIndex ? (
                      <p className="mt-0.5 flex justify-between">
                        <span className="text-[#8c8c8c]">Lock vs market</span>
                        <span
                          className={
                            view.locked.minor - hoverValue.minor >= 0n
                              ? "text-positive"
                              : "text-negative"
                          }
                        >
                          {signed(view.locked.minor - hoverValue.minor)}
                        </span>
                      </p>
                    ) : null}
                    <p className="mt-1.5 text-[11px] text-[#808080]">Click to lock here</p>
                  </div>
                ) : null}
              </>
            )}
          </div>

          {/* Legend, source and the next step */}
          <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-white/[0.08] pt-5 text-[12px] text-[#8c8c8c]">
            <span className="inline-flex items-center gap-2">
              <span className="h-0.5 w-5 bg-white" aria-hidden="true" />
              Locked payout
            </span>
            <span className="inline-flex items-center gap-2">
              <span
                className="h-px w-5 bg-gradient-to-r from-white/25 to-white/90"
                aria-hidden="true"
              />
              Unhedged value
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-sm bg-positive/40" aria-hidden="true" />
              Protected
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-sm bg-negative/40" aria-hidden="true" />
              Given up for certainty
            </span>
            <span className="font-mono-ui text-[11px] text-[#707070] lg:ml-auto">
              {series ? (
                <>
                  <a
                    href={series.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline decoration-white/20 underline-offset-4 hover:text-white hover:decoration-white"
                  >
                    {series.source}
                  </a>
                  {series.live && updatedAt ? ` · updated ${ago(now - updatedAt)}` : ""}
                </>
              ) : null}
            </span>
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-xl text-[12px] leading-relaxed text-[#707070]">
              Market prices, for illustration. A real lock is priced with forward points and an
              upfront fee, shown before you commit.
            </p>
            <TrackedLink
              cta="live_hedge_lock"
              href={runwayNewLockHref(amount.minor / 1_000_000n, 30 * 86_400)}
              className="fyn-pill-dark"
            >
              <span>Lock {formatMoney(amount).replace(/\.00$/, "")} for real</span>
              <span className="fyn-chevron" aria-hidden="true">
                ›
              </span>
            </TrackedLink>
          </div>
        </div>
      </div>
    </section>
  );
}

function Segmented({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-full border border-white/[0.12] bg-white/[0.03] p-1"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={
            "font-mono-ui h-8 rounded-full px-3 text-[12px] transition-colors " +
            (o.value === value ? "bg-white text-black" : "text-[#a0a0a0] hover:text-white")
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Figure({
  label,
  sub,
  tone,
  children,
}: {
  label: string;
  sub: string;
  tone?: "up" | "down";
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col-reverse">
      <dt className="mt-1 text-[12px] text-[#808080]">
        {label}
        <span className="block text-[11px] text-[#5c5c5c]">{sub}</span>
      </dt>
      <dd
        className={
          "tabular truncate text-xl font-normal tracking-tight sm:text-2xl " +
          (tone === "up" ? "text-positive" : tone === "down" ? "text-negative" : "text-white")
        }
      >
        {children}
      </dd>
    </div>
  );
}

function AxisTag({
  x,
  y,
  solid,
  children,
}: {
  x: number;
  y: number;
  solid?: boolean;
  children: string;
}) {
  const w = 82;
  return (
    <g transform={`translate(${x} ${y - 10})`} style={{ transition: "transform 300ms" }}>
      <rect
        width={w}
        height={20}
        rx={10}
        fill={solid ? "#fff" : "#1c1c1c"}
        stroke={solid ? "none" : "rgba(255,255,255,0.2)"}
      />
      <text
        x={w / 2}
        y={14}
        textAnchor="middle"
        className="font-mono-ui"
        fontSize="10.5"
        fill={solid ? "#000" : "#fff"}
      >
        {children}
      </text>
    </g>
  );
}
