import { Badge, type BadgeTone } from "@certa/ui";
import type { Customer, Lock } from "@certa-fx/sdk";

const LOCK: Record<Lock["status"], [BadgeTone, string]> = {
  pending: ["caution", "Pending"],
  active: ["accent", "Active"],
  settled: ["positive", "Settled"],
  cancelled: ["neutral", "Cancelled"],
  defaulted: ["negative", "Defaulted"],
  expired: ["neutral", "Expired"],
};

export function LockStatusBadge({ status }: { status: Lock["status"] }) {
  const [tone, label] = LOCK[status] ?? ["neutral", status];
  return <Badge tone={tone}>{label}</Badge>;
}

const KYB: Record<Customer["kybStatus"], [BadgeTone, string]> = {
  not_started: ["neutral", "Not started"],
  pending: ["caution", "In review"],
  approved: ["positive", "Approved"],
  rejected: ["negative", "Rejected"],
};

export function KybBadge({ status }: { status: Customer["kybStatus"] }) {
  const [tone, label] = KYB[status] ?? ["neutral", status];
  return <Badge tone={tone}>{label}</Badge>;
}

export const LOCK_STATUSES = Object.keys(LOCK) as Lock["status"][];
export const lockStatusLabel = (s: Lock["status"]) => LOCK[s]?.[1] ?? s;
