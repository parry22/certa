import Script from "next/script";
import { umamiScript } from "../lib/analytics";

/** Loads self-hosted Umami after hydration when it is configured; otherwise nothing. */
export function Umami() {
  const umami = umamiScript();
  if (!umami) return null;
  return (
    <Script
      src={umami.src}
      data-website-id={umami.websiteId}
      data-do-not-track="true"
      strategy="afterInteractive"
    />
  );
}
