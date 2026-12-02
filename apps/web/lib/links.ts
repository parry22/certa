/**
 * Where each call to action goes. The apps run on their own ports locally; deployed
 * environments set the public URLs.
 */
export const LINKS = {
  runway: process.env.NEXT_PUBLIC_CERTA_RUNWAY_URL ?? "http://localhost:3001",
  docs: process.env.NEXT_PUBLIC_CERTA_DOCS_URL ?? "http://localhost:3005",
  /** Sandbox access requests go to this inbox until the public API (Phase 4) issues keys. */
  accessEmail: process.env.NEXT_PUBLIC_CERTA_ACCESS_EMAIL ?? "access@certa.example",
} as const;
