/**
 * The admin API client. Server only: it is imported by Server Components, Server Functions
 * and Route Handlers, which hold the operator's token. Never import it from a client file.
 *
 * Every call answers a result, never throws: a failure carries a plain-language message the
 * page can show as is, and `reason: "unauthorized"` when the API refused the token (the page
 * then signs the operator out).
 */
import type { InterestKind, ReconciliationRun, SiteInterest, SiteInterestPage } from "./types";

const DEFAULT_API_URL = "http://localhost:4000";
const TIMEOUT_MS = 15_000;

/** CERTA_API_URL, default http://localhost:4000. */
export function apiBaseUrl(): string {
  return (process.env.CERTA_API_URL || DEFAULT_API_URL).replace(/\/+$/, "");
}

const LOOPBACK_HOST = /^(localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

/**
 * Why the console will not send the admin token to `url`, or null when it may. The token is
 * the API's master key: it goes only over HTTPS, or plain HTTP to this machine (local runs).
 * `CERTA_ADMIN_ALLOW_HTTP=1` allows plain HTTP elsewhere, for a private network you trust.
 */
export function apiUrlProblem(url: string, allowHttp = false): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `CERTA_API_URL is not a URL (${url}). Set it to the API's address, for example https://api.example.com.`;
  }
  if (parsed.username || parsed.password) {
    return "CERTA_API_URL must not carry a user name or password.";
  }
  if (parsed.protocol === "https:") return null;
  if (parsed.protocol !== "http:") {
    return `CERTA_API_URL must be an http or https URL, not ${parsed.protocol}`;
  }
  if (allowHttp || LOOPBACK_HOST.test(parsed.hostname)) return null;
  return `CERTA_API_URL (${parsed.origin}) is plain HTTP to another machine: the admin token would cross the network unencrypted. Use https, or set CERTA_ADMIN_ALLOW_HTTP=1 for a private network you trust.`;
}

export type ProblemReason =
  "unauthorized" | "disabled" | "unreachable" | "missing" | "rejected" | "failed";

export interface ApiProblem {
  reason: ProblemReason;
  status: number | null;
  /** The API's error code, e.g. ALREADY_REVIEWED. */
  code: string | null;
  message: string;
  requestId: string | null;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiProblem };

/** Plain-language text for a failure, also used for failures passed in a URL (by reason). */
export function problemMessage(reason: ProblemReason, detail?: string): string {
  switch (reason) {
    case "unauthorized":
      return "The API did not accept the admin token. It may have been rotated: sign in again with the current ADMIN_API_TOKEN.";
    case "disabled":
      return "Admin endpoints are switched off on the API. Set ADMIN_API_TOKEN (and the database) on the API and restart it.";
    case "unreachable":
      return `Could not reach the API at ${apiBaseUrl()}. Check that it is running and that CERTA_API_URL points at it.`;
    case "missing":
      return detail ?? "The API does not have this endpoint yet. Deploy the latest API.";
    case "rejected":
      return detail ?? "The API rejected the request.";
    case "failed":
      return (
        detail ?? "The API hit an error. Try again; if it keeps happening, check the API logs."
      );
  }
}

interface CallOptions {
  method?: "GET" | "POST";
  body?: unknown;
  /** What to say when the API answers 404 for this call. */
  notFound?: string;
}

async function call<T>(token: string, path: string, opts: CallOptions = {}): Promise<ApiResult<T>> {
  const base = apiBaseUrl();
  const refused = apiUrlProblem(base, process.env.CERTA_ADMIN_ALLOW_HTTP === "1");
  if (refused) {
    return {
      ok: false,
      error: { reason: "failed", status: null, code: null, message: refused, requestId: null },
    };
  }
  const url = `${base}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    return {
      ok: false,
      error: {
        reason: "unreachable",
        status: null,
        code: null,
        message: timedOut
          ? `The API at ${apiBaseUrl()} did not answer within ${TIMEOUT_MS / 1000} seconds. Try again.`
          : problemMessage("unreachable"),
        requestId: null,
      },
    };
  }

  const requestId = res.headers.get("request-id");
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (res.ok) return { ok: true, data: json as T };

  const body = (json ?? {}) as { error?: unknown; message?: unknown };
  const code = typeof body.error === "string" ? body.error : null;
  const apiMessage = typeof body.message === "string" ? body.message : null;
  const fail = (reason: ProblemReason, message: string): ApiResult<T> => ({
    ok: false,
    error: { reason, status: res.status, code, message, requestId },
  });

  if (res.status === 401) return fail("unauthorized", problemMessage("unauthorized"));
  if (res.status === 503 && code === "ADMIN_DISABLED") {
    return fail("disabled", problemMessage("disabled"));
  }
  if (res.status === 404 && opts.notFound) return fail("missing", opts.notFound);
  if (res.status === 429) {
    return fail("rejected", "Too many requests to the API. Wait a minute and try again.");
  }
  if (res.status >= 400 && res.status < 500) {
    return fail(
      "rejected",
      apiMessage
        ? `The API said: ${apiMessage}`
        : `The API rejected the request (HTTP ${res.status}).`,
    );
  }
  const ref = requestId ? ` Request id for the logs: ${requestId}.` : "";
  return fail(
    "failed",
    `The API hit an error (HTTP ${res.status}). Try again; if it keeps happening, check the API logs.${ref}`,
  );
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function malformed<T>(what: string): ApiResult<T> {
  return {
    ok: false,
    error: {
      reason: "failed",
      status: null,
      code: null,
      message: `The API answered, but not with the ${what} the console expects. The API and console versions may differ.`,
      requestId: null,
    },
  };
}

/** GET /admin/reconciliation/unreviewed: runs with mismatches no one has reviewed. */
export async function listUnreviewedRuns(token: string): Promise<ApiResult<ReconciliationRun[]>> {
  const res = await call<unknown>(token, "/admin/reconciliation/unreviewed");
  if (!res.ok) return res;
  if (!isObject(res.data) || !Array.isArray(res.data.runs)) return malformed("list of runs");
  return { ok: true, data: res.data.runs as ReconciliationRun[] };
}

export interface ReviewOutcome {
  run: ReconciliationRun;
  /** The API's reminder that reviewing never unpauses. */
  note: string;
}

/** POST /admin/reconciliation/:id/review with `{ actor, reason }` (reason: 10–2000 chars). */
export async function reviewRun(
  token: string,
  id: string,
  body: { actor: string; reason: string },
): Promise<ApiResult<ReviewOutcome>> {
  return call<ReviewOutcome>(token, `/admin/reconciliation/${encodeURIComponent(id)}/review`, {
    method: "POST",
    body,
    notFound: "That run no longer exists. Reload the list.",
  });
}

/** POST /admin/reconciliation/run: queue an on-demand run. Answers with the queued job id. */
export async function requestReconciliationRun(
  token: string,
): Promise<ApiResult<{ queued: boolean; job: string }>> {
  return call<{ queued: boolean; job: string }>(token, "/admin/reconciliation/run", {
    method: "POST",
    body: {},
  });
}

export const MAX_INTEREST_LIMIT = 200;

/** GET /admin/site-interest: waitlist sign-ups and demo requests, newest first. */
export async function listSiteInterest(
  token: string,
  q: { kind?: InterestKind | null; limit?: number; cursor?: string | null } = {},
): Promise<ApiResult<SiteInterestPage>> {
  const params = new URLSearchParams();
  if (q.kind) params.set("kind", q.kind);
  params.set("limit", String(Math.min(Math.max(q.limit ?? 50, 1), MAX_INTEREST_LIMIT)));
  if (q.cursor) params.set("cursor", q.cursor);
  const res = await call<unknown>(token, `/admin/site-interest?${params}`, {
    notFound:
      "This API does not serve waitlists and demo requests yet (GET /admin/site-interest). Deploy the latest API.",
  });
  if (!res.ok) return res;
  const d = res.data;
  if (!isObject(d) || !Array.isArray(d.data)) return malformed("list of sign-ups");
  const nextCursor = typeof d.nextCursor === "string" && d.nextCursor !== "" ? d.nextCursor : null;
  return { ok: true, data: { data: d.data as SiteInterest[], nextCursor } };
}

export interface InterestCounts {
  total: number;
  byKind: Record<string, number>;
  /** True when counting stopped at the page cap: the real numbers are higher. */
  capped: boolean;
}

/** Count every sign-up by kind, reading at most `maxPages` pages of 200. */
export async function countSiteInterest(
  token: string,
  maxPages = 10,
): Promise<ApiResult<InterestCounts>> {
  const counts: InterestCounts = { total: 0, byKind: {}, capped: false };
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const res = await listSiteInterest(token, { limit: MAX_INTEREST_LIMIT, cursor });
    if (!res.ok) return res;
    for (const row of res.data.data) {
      counts.total += 1;
      counts.byKind[row.kind] = (counts.byKind[row.kind] ?? 0) + 1;
    }
    if (res.data.nextCursor === null || res.data.nextCursor === cursor) {
      return { ok: true, data: counts };
    }
    cursor = res.data.nextCursor;
  }
  return { ok: true, data: { ...counts, capped: true } };
}
