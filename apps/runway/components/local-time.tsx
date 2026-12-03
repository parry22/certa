"use client";
import { utcDateTime } from "../lib/format";
import { useIsClient } from "./use-is-client";

/**
 * A timestamp in the reader's own time zone. The server (and the first paint) shows UTC, so
 * the HTML always matches; the browser then switches to local time.
 */
export function LocalTime({ iso, withZone = true }: { iso: string; withZone?: boolean }) {
  const client = useIsClient();
  if (!client) return <time dateTime={iso}>{utcDateTime(iso)}</time>;
  const d = new Date(iso);
  const text = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(withZone ? { timeZoneName: "short" } : {}),
  }).format(d);
  return <time dateTime={iso}>{text}</time>;
}
