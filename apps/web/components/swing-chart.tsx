"use client";

import { useId, useMemo } from "react";
import { formatMoney, type Money } from "@certa/money";
import { Money as MoneyText } from "@certa/ui";
import { dayLabel, swingChart, type SwingData } from "../lib/swing-chart";

const WIDTH = 600;
const HEIGHT = 120;

/**
 * What the chosen amount was worth, unhedged, over the last 12 months (W5): month-end ECB
 * reference rates as a line, and the real swing between the best and worst day in the caption.
 * Plain SVG, no chart library.
 */
export function SwingChartFigure({ amount, data }: { amount: Money; data: SwingData }) {
  const id = useId();
  const chart = useMemo(
    () => swingChart(amount, data, { width: WIDTH, height: HEIGHT, pad: 8 }),
    [amount, data],
  );
  const first = chart.points[0]!;
  const last = chart.points.at(-1)!;
  const amountText = formatMoney(amount, { display: "code" });

  return (
    <figure className="mt-5 rounded-xl border border-white/[0.08] bg-[#0d0d0d] p-5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono-ui text-[10px] tracking-[0.14em] text-[#808080] uppercase">
          Unhedged, last 12 months
        </span>
        <span className="font-mono-ui text-[11px] text-[#8c8c8c]">
          Swing <MoneyText value={chart.swing} className="text-white" />
        </span>
      </div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="mt-3 h-24 w-full overflow-visible"
        role="img"
        aria-labelledby={`${id}-title ${id}-desc`}
      >
        <title id={`${id}-title`}>{`EURC value of ${amountText}, unhedged`}</title>
        <desc id={`${id}-desc`}>
          {`Month-end value from ${first.label} to ${last.label}: lowest ${formatMoney(chart.monthLow.eurc)} in ${chart.monthLow.label}, highest ${formatMoney(chart.monthHigh.eurc)} in ${chart.monthHigh.label}.`}
        </desc>
        <path d={chart.area} fill="rgba(255,255,255,0.08)" />
        <path
          d={chart.line}
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div
        className="font-mono-ui mt-1.5 flex justify-between text-[11px] text-[#808080]"
        aria-hidden="true"
      >
        <span>{first.label}</span>
        <span>{last.label}</span>
      </div>
      <figcaption className="mt-3 text-[12px] leading-relaxed text-[#8c8c8c]">
        Unhedged, {amountText} was worth between{" "}
        <MoneyText value={chart.dayLow.eurc} className="text-white" /> (
        {dayLabel(chart.dayLow.date)}) and{" "}
        <MoneyText value={chart.dayHigh.eurc} className="text-white" /> (
        {dayLabel(chart.dayHigh.date)}): a swing of{" "}
        <MoneyText value={chart.swing} className="text-white" />. The line shows month-end values.
        Source:{" "}
        <a
          href={data.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
        >
          {data.source}
        </a>
        .
      </figcaption>
    </figure>
  );
}
