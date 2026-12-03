import type { ReactNode } from "react";
import { cn } from "@certa/ui";

type Tone = "neutral" | "caution" | "negative" | "positive";

const tones: Record<Tone, string> = {
  neutral: "border-line bg-surface text-ink-muted",
  caution: "border-caution/30 bg-caution/[0.06] text-ink",
  negative: "border-negative/40 bg-negative/[0.08] text-ink",
  positive: "border-positive/30 bg-positive/[0.06] text-ink",
};

const dot: Record<Tone, string> = {
  neutral: "bg-ink-dim",
  caution: "bg-caution",
  negative: "bg-negative",
  positive: "bg-positive",
};

/** A status or alert line. Errors are announced (role="alert"); the rest are polite. */
export function Notice({
  tone = "neutral",
  title,
  children,
  className,
}: {
  tone?: Tone;
  title?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "negative" ? "alert" : "status"}
      className={cn(
        "flex gap-3 rounded-card border px-4 py-3.5 text-[14px]",
        tones[tone],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full", dot[tone])}
      />
      <div className="min-w-0 leading-relaxed">
        {title ? <p className="font-medium text-ink">{title}</p> : null}
        {children ? (
          <div className={cn(title && "mt-0.5", "text-ink-muted")}>{children}</div>
        ) : null}
      </div>
    </div>
  );
}
