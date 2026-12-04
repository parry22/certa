/** Formatting and parsing for fixed-point amounts. */

/** Fixed-point value with `decimals` decimals, rounded to `places`, with thousands commas. */
export function formatUnits(value: bigint, decimals: number, places: number): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const factor = 10n ** BigInt(places);
  const rounded = (abs * factor + scale / 2n) / scale;
  const whole = (rounded / factor).toLocaleString("en-US");
  const frac = places > 0 ? "." + (rounded % factor).toString().padStart(places, "0") : "";
  return `${neg ? "-" : ""}${whole}${frac}`;
}

/** "12.5" shares to 8-decimal share units; null if not a positive number with ≤ 8 decimals. */
export function parseShares(input: string): bigint | null {
  const m = /^(\d{1,9})(?:\.(\d{1,8}))?$/.exec(input.trim());
  if (!m) return null;
  const units = BigInt(m[1]!) * 10n ** 8n + BigInt((m[2] ?? "").padEnd(8, "0") || "0");
  return units > 0n ? units : null;
}
