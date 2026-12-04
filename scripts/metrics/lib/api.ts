/**
 * A small client for the WeaveOS API that the metrics time themselves: every call returns its
 * status, body and duration, and refusals come back as data rather than exceptions. It waits
 * out a 429 as Retry-After says (up to two minutes) and retries 5xx and network errors with the
 * same Idempotency-Key, as the SDKs do.
 */
import { randomUUID } from "node:crypto";

export interface ApiResult<T = Record<string, unknown>> {
  status: number;
  body: T;
  /** Duration of the last attempt, milliseconds. */
  ms: number;
}

export interface ErrorBody {
  code: string;
  message: string;
  field?: string | null;
  detail?: Record<string, unknown>;
  requestId?: string;
}

export class ApiFailure extends Error {
  constructor(
    readonly what: string,
    readonly result: ApiResult<unknown>,
  ) {
    const b = result.body as Partial<ErrorBody> | undefined;
    super(`${what}: HTTP ${result.status} ${b?.code ?? ""} ${b?.message ?? ""}`.trim());
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Api {
  /** 429s waited out, for the report. */
  rateLimited = 0;

  constructor(
    readonly baseUrl: string,
    private readonly key: string,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  async call<T = Record<string, unknown>>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    o: { idempotencyKey?: string; wait429?: boolean } = {},
  ): Promise<ApiResult<T>> {
    const idem = method === "POST" ? (o.idempotencyKey ?? randomUUID()) : undefined;
    for (let attempt = 0; ; attempt++) {
      const t0 = performance.now();
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${this.key}`,
            ...(idem ? { "idempotency-key": idem } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        if (attempt < 3) {
          await sleep(1_000 * 2 ** attempt);
          continue;
        }
        throw e;
      }
      const ms = performance.now() - t0;
      const text = await res.text();
      const parsed = (text ? JSON.parse(text) : undefined) as T;
      if (res.status === 429 && o.wait429 !== false) {
        const after = Number(res.headers.get("retry-after") ?? "5");
        if (after <= 120 && attempt < 10) {
          this.rateLimited++;
          this.log(`rate limited on ${path}; waiting ${after} s`);
          await sleep(after * 1000 + 250);
          continue;
        }
      }
      if ((res.status >= 500 || res.status === 409) && attempt < 3) {
        const code = (parsed as Partial<ErrorBody> | undefined)?.code;
        // 409 only when the same Idempotency-Key is still running (a retry overlapped).
        if (res.status >= 500 || code === "IDEMPOTENCY_KEY_IN_USE") {
          await sleep(1_000 * 2 ** attempt);
          continue;
        }
      }
      return { status: res.status, body: parsed, ms };
    }
  }

  /** The body of a call that must succeed with one of `ok`; otherwise an ApiFailure. */
  async must<T = Record<string, unknown>>(
    what: string,
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    ok: number[] = [200, 201, 202],
  ): Promise<T> {
    const r = await this.call<T>(method, path, body);
    if (!ok.includes(r.status)) throw new ApiFailure(what, r);
    return r.body;
  }
}

/** Spaces calls to at most `perMinute`, for the per-customer quote cap (30 a minute). */
export class Pacer {
  private next = 0;
  constructor(private readonly perMinute: number) {}
  async wait(): Promise<void> {
    const gap = 60_000 / this.perMinute;
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + gap;
    if (at > now) await sleep(at - now);
  }
}

export { sleep };
