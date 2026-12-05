/**
 * Webhook signature checks. WeaveOS signs each delivery:
 *
 *   WeaveOS-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
 *
 * with one `v1` per active secret (two for 24 hours after a rotation). Check the raw body as
 * received, before any JSON parsing, and refuse anything older than 5 minutes.
 */
import type { WeaveOSEvent } from "./client.js";

export const SIGNATURE_HEADER = "WeaveOS-Signature";
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const enc = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compare without leaking where the strings differ. */
function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * True when `header` is a fresh signature of `rawBody` by `secret` (or by any of `secret`'s
 * entries, while you rotate your own copy).
 */
export async function verifyWebhook(
  rawBody: string,
  header: string | null | undefined,
  secret: string | readonly string[],
  opts: { toleranceSeconds?: number; now?: Date } = {},
): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(",").map((p) => {
    const i = p.indexOf("=");
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
  });
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const now = (opts.now ?? new Date()).getTime() / 1000;
  if (
    !Number.isInteger(t) ||
    Math.abs(now - t) > (opts.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS)
  ) {
    return false;
  }
  const given = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  for (const s of typeof secret === "string" ? [secret] : secret) {
    const want = await hmacHex(s, `${t}.${rawBody}`);
    if (given.some((g) => equal(g, want))) return true;
  }
  return false;
}

/** Verify, then parse: the event, or a thrown error when the signature does not check out. */
export async function constructEvent(
  rawBody: string,
  header: string | null | undefined,
  secret: string | readonly string[],
  opts: { toleranceSeconds?: number; now?: Date } = {},
): Promise<WeaveOSEvent> {
  if (!(await verifyWebhook(rawBody, header, secret, opts))) {
    throw new Error("WeaveOS webhook signature check failed: refuse this request (400).");
  }
  return JSON.parse(rawBody) as WeaveOSEvent;
}
