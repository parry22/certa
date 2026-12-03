/**
 * What may go into a log line about an error. viem errors carry the RPC URL, which can hold a
 * provider key, and database errors can carry the connection string: keep viem's short message
 * when there is one, and replace every URL with `<url>`. Shared by services/api and the keeper.
 */
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;

const stripUrls = (s: string) => s.replace(URL_PATTERN, "<url>");

export function safeError(err: unknown): { message: string; name?: string; code?: string } {
  if (err === null || typeof err !== "object") return { message: stripUrls(String(err)) };
  const e = err as { shortMessage?: unknown; message?: unknown; name?: unknown; code?: unknown };
  const message =
    typeof e.shortMessage === "string" && e.shortMessage !== ""
      ? e.shortMessage
      : typeof e.message === "string"
        ? e.message
        : String(err);
  return {
    message: stripUrls(message),
    ...(typeof e.name === "string" ? { name: e.name } : {}),
    ...(typeof e.code === "string" || typeof e.code === "number" ? { code: String(e.code) } : {}),
  };
}
