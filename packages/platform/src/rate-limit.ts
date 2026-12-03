/**
 * Per-key request limits (decision P11): a token bucket of 200 that refills at 100 a second,
 * so a key can burst to 200 and sustain 100 requests per second.
 */
import { isIP } from "node:net";
import type { Redis } from "ioredis";
import { embeddedIpv4, ipv6Words } from "./webhooks.js";

/**
 * What per-address limits count by. An IPv6 client usually holds a whole /64 (one subnet per
 * home or server) and can pick a fresh address from it for every request, so counting full
 * addresses would let one client past any per-IP limit. IPv6 is therefore keyed by its /64,
 * and an IPv4-mapped address (`::ffff:1.2.3.4`, as a dual-stack socket reports IPv4 clients)
 * by the IPv4 address it carries. IPv4 and anything unparseable are kept as given.
 */
export function addressKey(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const words = ipv6Words(ip);
  if (!words) return ip;
  const v4 = embeddedIpv4(words);
  if (v4) return v4;
  return `${words
    .slice(0, 4)
    .map((w) => w.toString(16))
    .join(":")}::/64`;
}

export interface BucketOptions {
  /** Tokens added per second. */
  ratePerSecond: number;
  /** Bucket size: the largest burst. */
  burst: number;
}

export const API_RATE_LIMIT: BucketOptions = { ratePerSecond: 100, burst: 200 };

export interface Taken {
  ok: boolean;
  /** Whole seconds until a token is free, when refused. */
  retryAfterSeconds: number;
}

export interface RequestLimiter {
  take(key: string, nowMs: number): Promise<Taken>;
}

function step(
  o: BucketOptions,
  state: { tokens: number; at: number } | undefined,
  nowMs: number,
): { tokens: number; at: number; taken: Taken } {
  const tokens = state
    ? Math.min(o.burst, state.tokens + ((nowMs - state.at) / 1000) * o.ratePerSecond)
    : o.burst;
  if (tokens >= 1)
    return { tokens: tokens - 1, at: nowMs, taken: { ok: true, retryAfterSeconds: 0 } };
  const wait = Math.max(1, Math.ceil((1 - tokens) / o.ratePerSecond));
  return { tokens, at: nowMs, taken: { ok: false, retryAfterSeconds: wait } };
}

export class MemoryRequestLimiter implements RequestLimiter {
  readonly #buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private readonly o: BucketOptions = API_RATE_LIMIT) {}
  async take(key: string, nowMs: number): Promise<Taken> {
    const r = step(this.o, this.#buckets.get(key), nowMs);
    this.#buckets.set(key, { tokens: r.tokens, at: r.at });
    return r.taken;
  }
}

// One round trip, atomic across API instances.
const BUCKET_LUA = `
local rate = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local s = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(s[1])
local at = tonumber(s[2])
if tokens == nil then tokens = burst else tokens = math.min(burst, tokens + ((now - at) / 1000) * rate) end
local ok = 0
if tokens >= 1 then tokens = tokens - 1; ok = 1 end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(burst / rate * 1000) + 1000)
return {ok, tostring(tokens)}
`;

export class RedisRequestLimiter implements RequestLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly o: BucketOptions = API_RATE_LIMIT,
  ) {}
  async take(key: string, nowMs: number): Promise<Taken> {
    const [ok, tokens] = (await this.redis.eval(
      BUCKET_LUA,
      1,
      `certa:rl:${key}`,
      this.o.ratePerSecond,
      this.o.burst,
      nowMs,
    )) as [number, string];
    if (ok === 1) return { ok: true, retryAfterSeconds: 0 };
    const wait = Math.max(1, Math.ceil((1 - Number(tokens)) / this.o.ratePerSecond));
    return { ok: false, retryAfterSeconds: wait };
  }
}
