/**
 * Webhook signing and delivery (decision P9).
 *
 * Signature header: `WeaveOS-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`, one
 * `v1` per active secret (two during the 24 hours after a rotation). Receivers check the
 * timestamp is within 5 minutes and that one `v1` matches.
 *
 * Outbound calls only go to public addresses: the URL's host is resolved and every address is
 * checked, and the request goes to the checked address (no second lookup an attacker could
 * change), with a 10-second deadline over the whole exchange, a 64 KB cap on the response read,
 * and no redirects.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { randomToken } from "./secrets.js";

export const SIGNATURE_HEADER = "WeaveOS-Signature";
export const SIGNATURE_TOLERANCE_SECONDS = 300;
/** Hard deadline over one whole send; `deliverDue` keeps its lease longer than this. */
export const DELIVERY_TIMEOUT_MS = 10_000;
/** Most response-body bytes read from a receiver before the connection is dropped. */
export const MAX_RESPONSE_BYTES = 64 * 1024;
/** Retries back off from 1 minute and stop 24 hours after the first attempt. */
export const RETRY_WINDOW_MS = 24 * 3_600_000;

export const newWebhookSecret = () => `whsec_${randomToken(40)}`;

export function sign(secrets: readonly string[], body: string, at: Date): string {
  const t = Math.floor(at.getTime() / 1000);
  const sigs = secrets.map(
    (s) => `v1=${createHmac("sha256", s).update(`${t}.${body}`).digest("hex")}`,
  );
  return [`t=${t}`, ...sigs].join(",");
}

/** What a receiver does: true if the header is fresh and signed with `secret`. */
export function verify(secret: string, body: string, header: string, now: Date): boolean {
  const parts = header.split(",").map((p) => p.split("=", 2) as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isInteger(t) || Math.abs(now.getTime() / 1000 - t) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }
  const want = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  return parts
    .filter(([k]) => k === "v1")
    .some(([, v]) => {
      const got = Buffer.from(v ?? "");
      return got.length === want.length && timingSafeEqual(got, want);
    });
}

/** Delay before attempt `n` (1-based, after the first): 1, 5, 30 minutes, then 2, 6, 12 hours. */
export function backoffMs(attempt: number): number {
  const steps = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 43_200_000];
  return steps[Math.min(attempt - 1, steps.length - 1)]!;
}

// Separate lists: Node's BlockList matches IPv4 addresses against IPv4-mapped IPv6 rules.
const blocked4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked4.addSubnet(net, bits, "ipv4");
}
// Prefixes that carry an IPv4 address are refused outright, whatever address they carry: a
// receiver has no reason to use them, and judging the embedded address would mean decoding
// each scheme. IPv4-mapped and IPv4-translated addresses are judged by the IPv4 address they
// carry (in isPublicAddress) before this list; their prefixes are here as a backstop.
const blocked6 = new BlockList();
for (const [net, bits] of [
  ["::", 96], // unspecified, loopback and IPv4-compatible (::a.b.c.d, deprecated)
  ["::ffff:0:0", 96], // IPv4-mapped
  ["::ffff:0:0:0", 96], // IPv4-translated
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48], // NAT64, local use
  ["2001::", 32], // Teredo
  ["2002::", 16], // 6to4
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked6.addSubnet(net, bits, "ipv6");
}

/** The eight 16-bit words of an IPv6 address, or null if it does not parse. */
export function ipv6Words(ip: string): number[] | null {
  let host: string;
  try {
    // The URL parser normalises every spelling (dotted tails, case, zeros) to compressed hex.
    host = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head = "", tail] = host.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const words =
    tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t];
  if (words.length !== 8) return null;
  return words.map((w) => parseInt(w, 16));
}

/**
 * The IPv4 address an IPv4-mapped (::ffff:a.b.c.d) or IPv4-translated (::ffff:0:a.b.c.d)
 * address carries, in either the dotted or the hex spelling; null for any other address.
 */
export function embeddedIpv4(w: number[]): string | null {
  const zero = (n: number) => w.slice(0, n).every((x) => x === 0);
  const mapped = zero(5) && w[5] === 0xffff;
  const translated = zero(4) && w[4] === 0xffff && w[5] === 0;
  if (!mapped && !translated) return null;
  return [w[6]! >> 8, w[6]! & 0xff, w[7]! >> 8, w[7]! & 0xff].join(".");
}

export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !blocked4.check(ip, "ipv4");
  if (v !== 6) return false;
  const words = ipv6Words(ip);
  if (!words) return false;
  // An IPv4-mapped IPv6 address (::ffff:10.0.0.1, ::ffff:a00:1) is judged as the IPv4 address
  // it carries.
  const v4 = embeddedIpv4(words);
  if (v4) return isPublicAddress(v4);
  return !blocked6.check(ip, "ipv6");
}

export class UnsafeUrl extends Error {}

export interface UrlPolicy {
  /** Local development only: allow http:// and loopback receivers. */
  allowLocal: boolean;
}

/** Check a webhook URL's shape (at registration). Its addresses are checked at each send. */
/** Plain HTTP and local addresses only on a developer's machine. */
export const urlPolicyFor = (env: string): UrlPolicy => ({ allowLocal: env === "local" });

export function checkUrlShape(raw: string, p: UrlPolicy): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UnsafeUrl("That is not a URL.");
  }
  if (u.protocol !== "https:" && !(p.allowLocal && u.protocol === "http:")) {
    throw new UnsafeUrl("Webhook URLs must use https.");
  }
  if (u.username || u.password) throw new UnsafeUrl("Webhook URLs cannot carry credentials.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host) && !p.allowLocal) {
    throw new UnsafeUrl("Webhook URLs must point at a public address.");
  }
  return u;
}

export interface SendResult {
  ok: boolean;
  status: number | null;
  error: string | null;
}

export type Resolver = (host: string) => Promise<string[]>;
const dnsResolve: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * POST `body` to `url`, signed. Never throws: failures come back as a result.
 *
 * `timeoutMs` is a hard deadline over the whole send (DNS, connect, request and response), not
 * Node's socket idle timeout: a receiver that drips one byte every few seconds never goes idle,
 * and one slow receiver would otherwise hold the worker's batch, and every organisation's
 * deliveries with it, past the lease (another worker then sends it again). The response body is
 * not used, so at most MAX_RESPONSE_BYTES of it is read before the socket is dropped.
 */
export async function send(
  url: string,
  body: string,
  signature: string,
  policy: UrlPolicy,
  resolve: Resolver = dnsResolve,
  timeoutMs: number = DELIVERY_TIMEOUT_MS,
): Promise<SendResult> {
  const tooSlow = () => new Error(`no answer in ${timeoutMs / 1000} s`);
  let timer: NodeJS.Timeout | undefined;
  // Fires once; whatever is in flight when it does (lookup or request) gives up.
  const deadline = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(tooSlow()), timeoutMs);
  });
  deadline.catch(() => {}); // handled by whichever race is running; never unhandled
  try {
    const u = checkUrlShape(url, policy);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : await Promise.race([resolve(host), deadline]);
    if (addresses.length === 0) throw new UnsafeUrl(`${host} does not resolve.`);
    if (!policy.allowLocal && !addresses.every(isPublicAddress)) {
      throw new UnsafeUrl(`${host} resolves to a private address.`);
    }
    const address = addresses[0]!;
    const status = await new Promise<number>((done, fail) => {
      const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(
        {
          host: address,
          servername: isIP(host) ? undefined : host,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method: "POST",
          headers: {
            Host: u.host,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
            "User-Agent": "WeaveOS-Webhooks/1",
            [SIGNATURE_HEADER]: signature,
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          let read = 0;
          // The body is not used: drain it so the connection ends cleanly, up to a cap.
          res.on("data", (chunk: Buffer) => {
            read += chunk.length;
            if (read > MAX_RESPONSE_BYTES) {
              // The status is already known; the rest of a huge body is not worth reading.
              done(status);
              req.destroy();
            }
          });
          res.on("end", () => done(status));
          res.on("error", fail);
        },
      );
      deadline.catch((e: Error) => {
        req.destroy(e);
        fail(e);
      });
      req.on("error", fail);
      req.end(body);
    });
    // Redirects are not followed: only 2xx counts as delivered.
    return { ok: status >= 200 && status < 300, status, error: null };
  } catch (e) {
    return { ok: false, status: null, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}
