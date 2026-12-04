/**
 * Links out of the dashboard. NEXT_PUBLIC_ values are inlined at build time, with the local
 * development ports as defaults; a hosted build without them fails instead (lib/hosting.ts).
 */
import { configuredUrl } from "./hosting";

export const DOCS_URL = configuredUrl(
  "NEXT_PUBLIC_CERTA_DOCS_URL",
  process.env.NEXT_PUBLIC_CERTA_DOCS_URL,
  "http://localhost:3010",
);
export const WEB_URL = configuredUrl(
  "NEXT_PUBLIC_CERTA_WEB_URL",
  process.env.NEXT_PUBLIC_CERTA_WEB_URL,
  "http://localhost:3000",
);

/** A page of the developer docs, e.g. `docs("/guides/webhooks")`. */
export const docs = (path = "") => `${DOCS_URL}${path}`;
