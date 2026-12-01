import { formatMoney, type Money as MoneyValue } from "@certa/money";
import { cn } from "./cn.js";

/**
 * The only way to show an amount in the UI: two decimals, currency symbol, thousands
 * separators, tabular figures. Never format money by hand.
 */
export function Money({
  value,
  display = "symbol",
  className,
}: {
  value: MoneyValue;
  display?: "symbol" | "code";
  className?: string;
}) {
  return (
    <span className={cn("tabular whitespace-nowrap", className)}>
      {formatMoney(value, { display })}
    </span>
  );
}
