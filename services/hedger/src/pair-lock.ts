/**
 * One hedger run per pair across every hedger process: a Redis lock with a token, released
 * only by its holder, and a TTL so a crashed holder cannot block the pair for long.
 */
import { randomUUID } from "node:crypto";
import type { PairLock } from "@certa/hedging";
import type { Pair } from "@certa/types";
import type { Redis } from "ioredis";

const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export class RedisPairLock implements PairLock {
  constructor(
    private readonly redis: Redis,
    private readonly ttlMs = 60_000,
  ) {}

  async withLock<T>(pair: Pair, fn: () => Promise<T>): Promise<T | null> {
    const key = `hedger:lock:${pair}`;
    const token = randomUUID();
    const ok = await this.redis.set(key, token, "PX", this.ttlMs, "NX");
    if (ok !== "OK") return null;
    try {
      return await fn();
    } finally {
      await this.redis.eval(RELEASE, 1, key, token);
    }
  }
}
