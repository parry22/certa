/** An error from the WeaveOS API, or from reaching it. */
export class WeaveOSError extends Error {
  override name = "WeaveOSError";
  /**
   * HTTP status; 0 when the API was not reached, a wait timed out, or the SDK refused a
   * response (`SECRET_NOT_REPLAYED`).
   */
  readonly status: number;
  /**
   * The API's error code (`QUOTE_EXPIRED`, `KYB_REQUIRED`…), or the SDK's own `NETWORK_ERROR`,
   * `TIMEOUT` or `SECRET_NOT_REPLAYED`.
   */
  readonly code: string;
  /** The request field at fault, if any. */
  readonly field: string | null;
  readonly docsUrl: string | null;
  /** Quote this when you contact us. */
  readonly requestId: string | null;
  readonly detail: Record<string, unknown> | undefined;

  constructor(e: {
    status: number;
    code: string;
    message: string;
    field?: string | null;
    docsUrl?: string | null;
    requestId?: string | null;
    detail?: Record<string, unknown>;
  }) {
    super(e.message);
    this.status = e.status;
    this.code = e.code;
    this.field = e.field ?? null;
    this.docsUrl = e.docsUrl ?? null;
    this.requestId = e.requestId ?? null;
    this.detail = e.detail;
  }

  static async from(res: Response): Promise<WeaveOSError> {
    const text = await res.text();
    try {
      const b = JSON.parse(text) as Record<string, unknown>;
      if (typeof b.code === "string" && typeof b.message === "string") {
        return new WeaveOSError({
          status: res.status,
          code: b.code,
          message: b.message,
          field: (b.field as string | null) ?? null,
          docsUrl: (b.docsUrl as string | null) ?? null,
          requestId: (b.requestId as string | null) ?? null,
          ...(b.detail ? { detail: b.detail as Record<string, unknown> } : {}),
        });
      }
    } catch {
      // not JSON: fall through
    }
    return new WeaveOSError({
      status: res.status,
      code: res.status >= 500 ? "INTERNAL" : "HTTP_ERROR",
      message: `HTTP ${res.status}: ${text.slice(0, 200)}`,
    });
  }
}
