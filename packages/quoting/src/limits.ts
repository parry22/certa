import type { Redis } from "ioredis";

/** Quote requests per API key per minute, so a customer cannot spam quotes to pick off stale prices. */
export interface RateLimiter {
  /** true when this request is allowed. */
  take(key: string, nowMs: number): Promise<boolean>;
}

export class MemoryRateLimiter implements RateLimiter {
  #windows = new Map<string, { minute: number; count: number }>();
  constructor(private readonly perMinute: number) {}
  async take(key: string, nowMs: number): Promise<boolean> {
    const minute = Math.floor(nowMs / 60_000);
    const w = this.#windows.get(key);
    if (!w || w.minute !== minute) {
      this.#windows.set(key, { minute, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= this.perMinute;
  }
}

/** Fixed one-minute windows in Redis, shared by every pricing instance. */
export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly perMinute: number,
  ) {}
  async take(key: string, nowMs: number): Promise<boolean> {
    const k = `certa:quotes:${key}:${Math.floor(nowMs / 60_000)}`;
    const n = await this.redis.incr(k);
    if (n === 1) await this.redis.expire(k, 120);
    return n <= this.perMinute;
  }
}
