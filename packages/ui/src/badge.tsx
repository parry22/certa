import type { ReactNode } from "react";
import { cn } from "./cn.js";

export type BadgeTone = "neutral" | "accent" | "positive" | "caution" | "negative";

const tones: Record<BadgeTone, string> = {
  neutral: "border-line bg-white/[0.04] text-ink-muted",
  accent: "border-line-strong bg-accent-100 text-ink",
  positive: "border-positive/30 bg-positive/10 text-positive",
  caution: "border-caution/30 bg-caution/10 text-caution",
  negative: "border-negative/30 bg-negative/10 text-negative",
};

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
        tones[tone],
      )}
    >
      {children}
    </span>
  );
}

/** Lock lifecycle states from the brief, plus the UI-only "maturing" state. */
export type LockStatus = "active" | "maturing" | "settled" | "cancelled" | "defaulted";

const statusTone: Record<LockStatus, BadgeTone> = {
  active: "accent",
  maturing: "caution",
  settled: "positive",
  cancelled: "neutral",
  defaulted: "negative",
};

const statusLabel: Record<LockStatus, string> = {
  active: "Active",
  maturing: "Maturing soon",
  settled: "Settled",
  cancelled: "Cancelled",
  defaulted: "Defaulted",
};

export function StatusBadge({ status }: { status: LockStatus }) {
  return <Badge tone={statusTone[status]}>{statusLabel[status]}</Badge>;
}
