import { Badge, StatusBadge } from "@certa/ui";

const MATURING_MS = 48 * 3_600_000;

/** A lock's status badge; active locks within 48 hours of maturity show "Maturing soon". */
export function LockStatus({
  status,
  maturity,
  now,
}: {
  status: string;
  maturity: string;
  now: number;
}) {
  switch (status) {
    case "active":
      return Date.parse(maturity) - now <= MATURING_MS ? (
        <StatusBadge status="maturing" />
      ) : (
        <StatusBadge status="active" />
      );
    case "settled":
    case "cancelled":
    case "defaulted":
      return <StatusBadge status={status} />;
    case "pending":
      return <Badge tone="caution">Confirming</Badge>;
    case "expired":
      return <Badge>Expired</Badge>;
    default:
      return <Badge>{status}</Badge>;
  }
}

export function KybBadge({ status }: { status: string }) {
  switch (status) {
    case "approved":
      return <Badge tone="positive">Approved</Badge>;
    case "pending":
      return <Badge tone="caution">Checking</Badge>;
    case "rejected":
      return <Badge tone="negative">Rejected</Badge>;
    default:
      return <Badge>Not started</Badge>;
  }
}
