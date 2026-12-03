import type { ReactNode } from "react";
import { LockSummary, Money, type LockSummaryRow } from "@certa/ui";
import { deliverMoney, rateText, receiveMoney, usdc } from "../lib/format";
import type { Side } from "../lib/types";
import { LocalTime } from "./local-time";

export interface TermsData {
  side: Side;
  deliverAmount: string;
  receiveAmount: string;
  rate: string;
  fee: string;
  partnerMarkup: string;
  deposit: string;
  maturity: string;
}

/**
 * A quote's or lock's terms. The rate never appears alone: LockSummary requires the fee,
 * deposit, settlement date and counterparty beside it.
 */
export function Terms({
  t,
  eyebrow,
  counterparty,
  status,
  note,
  extra = [],
  headline = "You receive, guaranteed",
}: {
  t: TermsData;
  eyebrow: string;
  counterparty: ReactNode;
  status?: ReactNode;
  note?: ReactNode;
  extra?: LockSummaryRow[];
  headline?: string;
}) {
  const markup = BigInt(t.partnerMarkup);
  return (
    <LockSummary
      eyebrow={eyebrow}
      status={status}
      headline={headline}
      amount={<Money value={receiveMoney(t.side, t.receiveAmount)} />}
      rate={rateText(t.rate)}
      fee={<Money value={usdc(BigInt(t.fee) + markup)} display="code" />}
      deposit={<Money value={usdc(t.deposit)} display="code" />}
      settles={<LocalTime iso={t.maturity} />}
      counterparty={counterparty}
      extra={[
        {
          label: "You deliver",
          value: <Money value={deliverMoney(t.side, t.deliverAmount)} display="code" />,
        },
        ...(markup > 0n
          ? [
              {
                label: "Fee includes partner markup",
                value: <Money value={usdc(markup)} display="code" />,
              },
            ]
          : []),
        ...extra,
      ]}
      note={note}
    />
  );
}
