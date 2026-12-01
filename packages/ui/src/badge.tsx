import type { ReactNode } from "react";
import { cn } from "./cn.js";

export type BadgeTone = "neutral" | "accent" | "positive" | "caution" | "negative";

const tones: Record<BadgeTone, string> = {
  neutral: "bg-line/60 text-ink-muted",
  accent: "bg-accent-100 text-accent-700",
  positive: "bg-positive/15 text-positive",
  caution: "bg-caution/20 text-ink",
  negative: "bg-negative/15 text-negative",
};

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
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
