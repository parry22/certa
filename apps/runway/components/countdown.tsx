"use client";

/** A visible expiry bar and seconds counter for a firm price. */
export function Countdown({ seconds, total }: { seconds: number; total: number }) {
  const pct = total > 0 ? Math.max(0, Math.min(100, (seconds / total) * 100)) : 0;
  const expired = seconds <= 0;
  return (
    <div aria-live="polite">
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-ink-muted">{expired ? "Price expired" : "Price firm for"}</span>
        <span
          className={`font-mono-ui ${expired ? "text-negative" : seconds <= 10 ? "text-caution" : "text-ink"}`}
        >
          {expired ? "0 s" : `${seconds} s`}
        </span>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/[0.08]">
        <div
          className={`h-full rounded-full transition-[width] duration-200 ease-linear motion-reduce:transition-none ${seconds <= 10 ? "bg-caution" : "bg-ink"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
