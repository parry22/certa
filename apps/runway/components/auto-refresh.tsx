"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-render the page from the server every few seconds while something is in flight. */
export function AutoRefresh({
  seconds = 3,
  active = true,
}: {
  seconds?: number;
  active?: boolean;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds, active]);
  return null;
}
