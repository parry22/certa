/**
 * The Certa API client. One instance per API key; no runtime dependencies (fetch and Web
 * Crypto), so it runs in Node 20+, Deno, Bun, edge runtimes and browsers.
 *
 * - Every POST gets an Idempotency-Key (a fresh UUID unless you pass one), kept across
 *   retries, so a retried request never does the work twice.
 * - 429, 5xx, 409 IDEMPOTENCY_KEY_IN_USE and network failures are retried with backoff,
 *   honouring Retry-After.
 * - A replayed response that lacks a one-time secret (webhook secret, customer token) is
 *   thrown as SECRET_NOT_REPLAYED rather than returned without it.
 * - Errors are thrown as CertaError with the API's code, message and request id.
 */
import { CertaError } from "./errors.js";
import type { components } from "./generated.js";

type S = components["schemas"];
export type Quote = S["Quote"];
export type QuoteRequest = S["QuoteRequest"];
export type Lock = S["Lock"];
export type LockRequest = S["LockRequest"];
export type CancelRequest = S["CancelRequest"];
export type LockWithTransactions = S["LockWithTransactions"];
export type Cancellation = S["Cancellation"];
export type SettlementPreview = S["SettlementPreview"];
export type Customer = S["Customer"];
export type CustomerRequest = S["CustomerRequest"];
export type Kyb = S["Kyb"];
export type KybRequest = S["KybRequest"];
export type Rates = S["Rates"];
export type Limits = S["Limits"];
export type Webhook = S["Webhook"];
export type WebhookWithSecret = S["WebhookWithSecret"];
export type WebhookRequest = S["WebhookRequest"];
export type CertaEvent = S["Event"];
export type EventType = S["EventType"];
export type CustomerToken = S["CustomerToken"];
export type CustomerTokenRequest = S["CustomerTokenRequest"];
export type FaucetGrant = S["FaucetGrant"];
export type Scenario = S["Scenario"];
export type SandboxAccount = S["SandboxAccount"];
export type SandboxPartner = S["SandboxPartner"];
/** A webhook delivery's body, by event type (`data` is the Quote, Lock or Customer). */
export type QuoteEvent = S["QuoteEvent"];
export type LockEvent = S["LockEvent"];
export type CustomerEvent = S["CustomerEvent"];
export type Execution = S["Execution"];

/** One page of a list. Pass `nextCursor` as `startingAfter` for the next. */
export interface Page<T> {
  data: T[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface PageParams {
  limit?: number;
  startingAfter?: string;
}

/** Retry-After values above this are thrown to the caller instead of slept through. */
const MAX_RETRY_AFTER_S = 60;

export interface CertaOptions {
  /** An `sk_test_…` or `sk_live_…` key, or a customer token (`ct_…`) in a browser. */
  apiKey: string;
  /** Default `https://api.certa.xyz` is not live yet; set your sandbox URL. */
  baseUrl?: string;
  /**
   * Retries after the first attempt, for 429, 5xx, 409 IDEMPOTENCY_KEY_IN_USE and network
   * failures. Default 2.
   */
  maxRetries?: number;
  /** Per-attempt timeout. Default 30 seconds. */
  timeoutMs?: number;
  /** A fetch to use instead of the global one (tests, proxies). */
  fetch?: typeof fetch;
}

export interface RequestOptions {
  /** Default: a fresh UUID per call (kept across that call's retries). */
  idempotencyKey?: string;
  /** Platform admins only: act for this organisation. */
  onBehalfOf?: string;
}

type Query = { [k: string]: string | number | undefined } | object;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uuid = () => globalThis.crypto.randomUUID();

/** The error code of an API error response, read without consuming the body. */
async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const b = (await res.clone().json()) as { code?: unknown };
    return typeof b.code === "string" ? b.code : undefined;
  } catch {
    return undefined;
  }
}

/** Throw when an idempotent replay comes back without the one-time secret it first carried. */
function requireSecret<T, K extends string>(
  r: { body: T; replayed: boolean },
  field: K,
  whatToDo: string,
): T & { [P in K]: string } {
  const value = (r.body as Record<string, unknown> | null)?.[field];
  if (typeof value !== "string") {
    throw new CertaError({
      status: 0,
      code: "SECRET_NOT_REPLAYED",
      message: r.replayed
        ? `The first response was lost and the API does not repeat one-time secrets, so this replay has no ${field}. ${whatToDo}`
        : `The response has no ${field}.`,
    });
  }
  return r.body as T & { [P in K]: string };
}

export class Certa {
  readonly baseUrl: string;
  readonly #key: string;
  readonly #maxRetries: number;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(opts: CertaOptions) {
    if (!opts.apiKey) throw new Error("Certa: pass apiKey (sk_test_… from the sandbox).");
    this.#key = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? "https://api.certa.xyz").replace(/\/+$/, "");
    this.#maxRetries = opts.maxRetries ?? 2;
    this.#timeoutMs = opts.timeoutMs ?? 30_000;
    this.#fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Send one request; the resource methods below are thin wrappers around this. */
  async request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    o: { body?: unknown; query?: Query } & RequestOptions = {},
  ): Promise<T> {
    return (await this.#send<T>(method, path, o)).body;
  }

  /** `request`, plus whether the API replayed a stored response (`Idempotent-Replayed`). */
  async #send<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    o: { body?: unknown; query?: Query } & RequestOptions = {},
  ): Promise<{ body: T; replayed: boolean }> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(o.query ?? {}) as [string, unknown][]) {
      if (v !== undefined) qs.set(k, String(v));
    }
    // Not qs.size: it is undefined in Node < 18.16 and Safari < 17.
    const search = qs.toString();
    const url = `${this.baseUrl}${path}${search ? `?${search}` : ""}`;
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#key}`,
      accept: "application/json",
    };
    if (method === "POST") {
      headers["content-type"] = "application/json";
      headers["idempotency-key"] = o.idempotencyKey ?? uuid();
    }
    if (o.onBehalfOf) headers["certa-on-behalf-of"] = o.onBehalfOf;
    const body = method === "POST" ? JSON.stringify(o.body ?? {}) : undefined;

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.#fetch(url, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(this.#timeoutMs),
        });
      } catch (e) {
        if (attempt < this.#maxRetries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new CertaError({
          status: 0,
          code: "NETWORK_ERROR",
          message: `Could not reach ${this.baseUrl}: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
      if (res.ok) {
        return {
          body: (res.status === 204 ? undefined : await res.json()) as T,
          replayed: res.headers.get("idempotent-replayed")?.toLowerCase() === "true",
        };
      }
      const after = Number(res.headers.get("retry-after"));
      // A wait longer than a minute (the faucet's once a day) is an answer, not a blip.
      const waitable = !(Number.isFinite(after) && after > MAX_RETRY_AFTER_S);
      // The same key is still running: wait, then ask again with that key for its result.
      const inUse = res.status === 409 && (await errorCode(res)) === "IDEMPOTENCY_KEY_IN_USE";
      const retryable = (res.status === 429 || res.status >= 500 || inUse) && waitable;
      if (retryable && attempt < this.#maxRetries) {
        await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : backoff(attempt));
        continue;
      }
      throw await CertaError.from(res);
    }
  }

  /** Every item of a list, page after page. */
  async *paginate<T>(
    list: (p: PageParams) => Promise<Page<T>>,
    params: PageParams = {},
  ): AsyncGenerator<T> {
    let startingAfter = params.startingAfter;
    for (;;) {
      const page = await list({ ...params, ...(startingAfter ? { startingAfter } : {}) });
      yield* page.data;
      if (!page.hasMore || !page.nextCursor) return;
      startingAfter = page.nextCursor;
    }
  }

  readonly quotes = {
    create: (body: QuoteRequest, o?: RequestOptions) =>
      this.request<Quote>("POST", "/v1/quotes", { body, ...o }),
    get: (id: string) => this.request<Quote>("GET", `/v1/quotes/${id}`),
  };

  readonly locks = {
    /**
     * Accept a quote. `execution: "managed"` signs with the customer's sandbox wallet;
     * `reference` is your own label for the lock (never on-chain).
     */
    create: (body: LockRequest, o?: RequestOptions) =>
      this.request<LockWithTransactions>("POST", "/v1/locks", { body, ...o }),
    get: (id: string) => this.request<Lock>("GET", `/v1/locks/${id}`),
    list: (
      q: PageParams & {
        status?: Lock["status"];
        customerId?: string;
        reference?: string;
        maturityFrom?: string;
        maturityTo?: string;
      } = {},
    ) => this.request<Page<Lock>>("GET", "/v1/locks", { query: q }),
    settle: (id: string, body: { execution?: Execution } = {}, o?: RequestOptions) =>
      this.request<LockWithTransactions>("POST", `/v1/locks/${id}/settle`, { body, ...o }),
    /**
     * Price an early exit (`previewOnly: true`), or confirm it. Pass the previewed `cost` as
     * `maxCost` to refuse a higher price: the API answers `PRICE_MOVED` and changes nothing.
     */
    cancel: (id: string, body: CancelRequest = {}, o?: RequestOptions) =>
      this.request<Cancellation>("POST", `/v1/locks/${id}/cancel`, { body, ...o }),
    preview: (id: string, marketRate: string) =>
      this.request<SettlementPreview>("GET", `/v1/locks/${id}/preview`, {
        query: { marketRate },
      }),
    /** Poll until the lock reaches one of `statuses` (default: any but pending). */
    waitFor: async (
      id: string,
      statuses: Lock["status"][] = ["active", "settled", "cancelled", "defaulted", "expired"],
      opts: { timeoutMs?: number; intervalMs?: number } = {},
    ): Promise<Lock> => {
      const end = Date.now() + (opts.timeoutMs ?? 120_000);
      for (;;) {
        const lock = await this.locks.get(id);
        if (statuses.includes(lock.status)) return lock;
        if (Date.now() > end) {
          throw new CertaError({
            status: 0,
            code: "TIMEOUT",
            message: `Lock ${id} is still ${lock.status}.`,
          });
        }
        await sleep(opts.intervalMs ?? 2_000);
      }
    },
  };

  readonly customers = {
    create: (body: CustomerRequest, o?: RequestOptions) =>
      this.request<Customer>("POST", "/v1/customers", { body, ...o }),
    get: (id: string) => this.request<Customer>("GET", `/v1/customers/${id}`),
    list: (q: PageParams = {}) =>
      this.request<Page<Customer>>("GET", "/v1/customers", { query: q }),
    startKyb: (id: string, body: KybRequest, o?: RequestOptions) =>
      this.request<Kyb>("POST", `/v1/customers/${id}/kyb`, { body, ...o }),
    /** Poll until the customer's checks are decided (approved or rejected). */
    waitForKyb: async (id: string, opts: { timeoutMs?: number; intervalMs?: number } = {}) => {
      const end = Date.now() + (opts.timeoutMs ?? 120_000);
      for (;;) {
        const c = await this.customers.get(id);
        if (c.kybStatus === "approved" || c.kybStatus === "rejected") return c;
        if (Date.now() > end) {
          throw new CertaError({
            status: 0,
            code: "TIMEOUT",
            message: `Customer ${id} checks are still ${c.kybStatus}.`,
          });
        }
        await sleep(opts.intervalMs ?? 2_000);
      }
    },
  };

  readonly customerTokens = {
    /** For the Lock button widget: call from your server, hand the token to the browser. */
    create: async (body: CustomerTokenRequest, o?: RequestOptions) =>
      requireSecret(
        await this.#send<CustomerToken>("POST", "/v1/customer-tokens", { body, ...o }),
        "token",
        "Create a new customer token.",
      ),
  };

  readonly rates = {
    get: (q: {
      pair: "USDC/EURC";
      side: "sell_base" | "buy_base";
      usdcNotional: string;
      tenorSeconds: number[] | number;
    }) =>
      this.request<Rates>("GET", "/v1/rates", {
        query: {
          ...q,
          tenorSeconds: Array.isArray(q.tenorSeconds) ? q.tenorSeconds.join(",") : q.tenorSeconds,
        },
      }),
  };

  readonly limits = {
    get: (q: { customerId?: string } = {}) =>
      this.request<Limits>("GET", "/v1/limits", { query: q }),
  };

  readonly webhooks = {
    create: async (body: WebhookRequest, o?: RequestOptions) => {
      const r = await this.#send<WebhookWithSecret>("POST", "/v1/webhooks", { body, ...o });
      return requireSecret(
        r,
        "secret",
        `Rotate the secret of webhook endpoint ${r.body.id}, or delete it and create a new one.`,
      );
    },
    list: () => this.request<{ data: Webhook[] }>("GET", "/v1/webhooks"),
    delete: (id: string) => this.request<void>("DELETE", `/v1/webhooks/${id}`),
    rotateSecret: async (id: string, o?: RequestOptions) =>
      requireSecret(
        await this.#send<WebhookWithSecret>("POST", `/v1/webhooks/${id}/rotate-secret`, { ...o }),
        "secret",
        "Rotate the secret again (with a new Idempotency-Key).",
      ),
  };

  readonly events = {
    list: (q: PageParams & { type?: EventType } = {}) =>
      this.request<Page<CertaEvent>>("GET", "/v1/events", { query: q }),
    get: (id: string) => this.request<CertaEvent>("GET", `/v1/events/${id}`),
    replay: (id: string, o?: RequestOptions) =>
      this.request<unknown>("POST", `/v1/events/${id}/replay`, { ...o }),
    /**
     * Wait for an event without a webhook endpoint: polls the event log until an event of
     * `type` matching `where` (for example, about one lock) appears.
     */
    waitFor: async (
      type: EventType,
      where: (e: CertaEvent) => boolean = () => true,
      opts: { timeoutMs?: number; intervalMs?: number } = {},
    ): Promise<CertaEvent> => {
      const end = Date.now() + (opts.timeoutMs ?? 120_000);
      for (;;) {
        for await (const e of this.paginate((p) => this.events.list({ ...p, type, limit: 100 }))) {
          if (where(e)) return e;
        }
        if (Date.now() > end) {
          throw new CertaError({ status: 0, code: "TIMEOUT", message: `No ${type} event yet.` });
        }
        await sleep(opts.intervalMs ?? 2_000);
      }
    },
  };

  /** Testing tools; they exist only in the sandbox (Arc testnet). */
  readonly sandbox = {
    faucet: (body: { customerId: string; wallet?: string }, o?: RequestOptions) =>
      this.request<FaucetGrant>("POST", "/v1/sandbox/faucet", { body, ...o }),
    /** Move a lock's maturity to now, or past its default grace. */
    advance: (lockId: string, to: "maturity" | "grace_end", o?: RequestOptions) =>
      this.request<LockWithTransactions>("POST", `/v1/sandbox/locks/${lockId}/advance`, {
        body: { to },
        ...o,
      }),
    moveRate: (bps: number, durationSeconds?: number, o?: RequestOptions) =>
      this.request<Scenario>("POST", "/v1/sandbox/scenarios", {
        body: { type: "rate_move", bps, ...(durationSeconds ? { durationSeconds } : {}) },
        ...o,
      }),
    expireQuote: (quoteId: string, o?: RequestOptions) =>
      this.request<Quote>("POST", `/v1/sandbox/quotes/${quoteId}/expire`, { ...o }),
    /** Activate your payout address for markups (a local sandbox run; markups pay test USDC). */
    activatePartner: (body: { payout?: string } = {}, o?: RequestOptions) =>
      this.request<SandboxPartner>("POST", "/v1/sandbox/partner/activate", { body, ...o }),
  };

  /** Get a sandbox key without signing in (sandbox only, 5 an hour per address). */
  static async signup(
    baseUrl: string,
    body: { email: string; organisationName?: string },
    opts: { fetch?: typeof fetch } = {},
  ): Promise<SandboxAccount> {
    const f = opts.fetch ?? globalThis.fetch.bind(globalThis);
    const res = await f(`${baseUrl.replace(/\/+$/, "")}/v1/sandbox/signup`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": uuid() },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await CertaError.from(res);
    return (await res.json()) as SandboxAccount;
  }
}

/** 0.5 s, 1 s, 2 s … up to 8 s, with jitter. */
function backoff(attempt: number): number {
  const base = Math.min(8_000, 500 * 2 ** attempt);
  return base / 2 + Math.random() * (base / 2);
}
