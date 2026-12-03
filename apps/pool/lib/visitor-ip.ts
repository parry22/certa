import { isIP } from "node:net";

/**
 * The visitor's IP address, from the request that reached this app server, to forward to the
 * API as `X-Forwarded-For` (server only). The API's per-address rate limits would otherwise
 * count every visitor as the app server; it believes the header only when the app server's
 * address is in its API_TRUST_PROXY.
 *
 * `x-forwarded-for`'s first hop, else `x-real-ip`. A malformed value is ignored, and never more
 * than one address is returned. The first hop is only as trustworthy as the proxy in front of
 * this app: it must set or overwrite the header, not append to what the client sent.
 */
export function visitorIp(headers: { get(name: string): string | null }): string | null {
  const first = headers.get("x-forwarded-for")?.split(",")[0];
  const fromForwarded = cleanIp(first);
  if (fromForwarded) return fromForwarded;
  return cleanIp(headers.get("x-real-ip"));
}

function cleanIp(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t && t.length <= 64 && isIP(t) !== 0 ? t : null;
}
