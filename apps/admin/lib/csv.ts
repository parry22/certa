import type { SiteInterest } from "./types";

/**
 * A cell a spreadsheet could run as a formula starts with one of these (OWASP "CSV
 * injection"): = + - @, and tab or carriage return, which some apps strip before parsing.
 * Excel also reads the full-width forms (＝ ＋ － ＠, typed by East Asian input methods) as
 * formula starts.
 */
const FORMULA_START = /^[=+\-@\t\r\uff1d\uff0b\uff0d\uff20]/;
/**
 * Quote anything with a comma, quote or line break (RFC 4180), and a semicolon too: Excel in
 * locales whose list separator is ";" (German, French and others) splits an unquoted field
 * there, so `a;=1+1` would put a live formula in the next cell.
 */
const NEEDS_QUOTES = /[",;\r\n]/;

/**
 * One CSV field (RFC 4180). A value that a spreadsheet would read as a formula gets a leading
 * apostrophe, so it shows as text; a value with a comma, quote or line break is quoted, with
 * inner quotes doubled. null and undefined are empty.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return NEEDS_QUOTES.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** One CSV line, CRLF-terminated. */
export function csvRow(cells: ReadonlyArray<string | number | null | undefined>): string {
  return `${cells.map(csvCell).join(",")}\r\n`;
}

export const INTEREST_CSV_COLUMNS = [
  "id",
  "kind",
  "email",
  "company",
  "volume",
  "message",
  "locale",
  "source",
  "createdAt",
] as const satisfies ReadonlyArray<keyof SiteInterest>;

export function interestCsvHeader(): string {
  return csvRow(INTEREST_CSV_COLUMNS);
}

export function interestCsvRow(r: SiteInterest): string {
  return csvRow(INTEREST_CSV_COLUMNS.map((c) => r[c]));
}
