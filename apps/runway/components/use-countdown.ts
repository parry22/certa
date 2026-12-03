"use client";
import { useEffect, useState } from "react";

/** How far the server's clock is ahead of this browser's, measured when an answer arrives. */
export const skewOf = (serverNow: string) => Date.parse(serverNow) - Date.now();

/** Whole seconds left until `expiresAt` on the server's clock (`skewMs` from `skewOf`). */
export function useCountdown(expiresAt: string | null, skewMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [expiresAt]);
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - (now + skewMs)) / 1000));
}
