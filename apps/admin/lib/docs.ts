/**
 * Operating docs the overview links to. docs/ has no runbooks yet (checked 2026-12-03): add
 * each one here when it is written, path relative to the repo root.
 */
export interface DocLink {
  title: string;
  path: string;
  note: string;
}

export const RUNBOOKS: DocLink[] = [];

export const REFERENCES: DocLink[] = [
  {
    title: "Admin powers and assumptions",
    path: "docs/audit/admin-powers-and-assumptions.md",
    note: "Every on-chain role, including who may pause and who may unpause.",
  },
];

/**
 * A browsable link for a repo path, from CERTA_ADMIN_DOCS_URL (for example a repository's
 * "blob/main" URL). Unset: null, and the page shows the path instead.
 */
export function docHref(path: string): string | null {
  const base = process.env.CERTA_ADMIN_DOCS_URL?.trim();
  if (!base || !/^https?:\/\//.test(base)) return null;
  return `${base.replace(/\/+$/, "")}/${path}`;
}
