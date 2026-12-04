"use client";

import { useEffect } from "react";

/** Inside a Base App or Farcaster mini app frame, tell the host the page is ready. */
export function MiniAppReady() {
  useEffect(() => {
    void (async () => {
      const { sdk } = await import("@farcaster/miniapp-sdk");
      if (await sdk.isInMiniApp()) await sdk.actions.ready();
    })().catch(() => undefined);
  }, []);
  return null;
}
