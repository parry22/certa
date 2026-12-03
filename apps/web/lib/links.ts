/**
 * Navigation targets across the Certa platform.
 */
export const LINKS = {
  runway: process.env.NEXT_PUBLIC_CERTA_RUNWAY_URL ?? "http://localhost:3001",
  pool: process.env.NEXT_PUBLIC_CERTA_POOL_URL ?? "http://localhost:3002",
  partners: process.env.NEXT_PUBLIC_CERTA_PARTNERS_URL ?? "http://localhost:3003",
  docs: process.env.NEXT_PUBLIC_CERTA_DOCS_URL ?? "http://localhost:3005",
  accessEmail: process.env.NEXT_PUBLIC_CERTA_ACCESS_EMAIL ?? "treasury@certa.finance",
} as const;
