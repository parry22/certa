/** Form checks that match the API spec's patterns, so most mistakes never reach the API. */

/** A web origin for a customer token: scheme, host and port, no path ("https://shop.example.com"). */
export function parseOrigin(
  input: string,
): { ok: true; origin: string } | { ok: false; error: string } {
  const t = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(t) || t.length > 255) {
    return {
      ok: false,
      error:
        "Enter the page's origin only, like https://shop.example.com or http://localhost:3000.",
    };
  }
  return { ok: true, origin: t };
}

/** An ISO 3166-1 alpha-2 country code, upper-cased: "de" → "DE". */
export function parseCountry(
  input: string,
): { ok: true; country: string } | { ok: false; error: string } {
  const t = input.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(t)
    ? { ok: true, country: t }
    : { ok: false, error: "Use the two-letter country code, like DE or US." };
}

/** An EVM address (checksum is checked by the API). */
export function isAddress(input: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(input.trim());
}

/** A customer token's lifetime in seconds: 60 to 3600, default 900. */
export function parseTtl(
  input: string,
): { ok: true; seconds: number } | { ok: false; error: string } {
  const t = input.trim();
  if (t === "") return { ok: true, seconds: 900 };
  if (!/^\d{1,5}$/.test(t)) return { ok: false, error: "Enter whole seconds." };
  const n = Number(t);
  return n >= 60 && n <= 3600
    ? { ok: true, seconds: n }
    : { ok: false, error: "A token lives from 60 to 3600 seconds." };
}

/** A UUID, as the API's ids are. */
export const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
