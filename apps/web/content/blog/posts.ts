/**
 * Blog posts (W12). The text of each post is the MDX file of the same slug in this folder;
 * this list holds what the index, the sitemap and the draft filter need. A post goes live
 * only when its `published` is set to true here, after the owner approves the text.
 */
export interface PostMeta {
  slug: string;
  title: string;
  summary: string;
  /** ISO date shown on the post. */
  date: string;
  published: boolean;
}

export const POSTS = [
  {
    slug: "why-stablecoin-businesses-need-fx-certainty",
    title: "Why stablecoin businesses need FX certainty",
    summary:
      "Lock a USDC to EURC rate for a future date: an exact payout at maturity, a deposit in escrow and a fee shown before you sign.",
    date: "2026-12-03",
    published: true,
  },
  {
    slug: "how-weaveos-hedges-your-lock",
    title: "How WeaveOS hedges your lock",
    summary:
      "Every lock is hedged: netting across locks, margin bands at the venues, and risk limits that pause new locks while open ones still settle.",
    date: "2026-12-03",
    published: true,
  },
] as const satisfies readonly PostMeta[];

export type PostSlug = (typeof POSTS)[number]["slug"];
