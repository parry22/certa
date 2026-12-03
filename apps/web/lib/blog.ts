import { POSTS, type PostMeta } from "../content/blog/posts";

/**
 * Drafts (posts with `published: false`) are visible only in `next dev`, or in a build made
 * with BLOG_SHOW_DRAFTS=1 (for review). Everywhere else they are not listed, not in the
 * sitemap, and their page answers 404.
 */
export function showDrafts(
  env: Record<string, string | undefined> = {
    NODE_ENV: process.env.NODE_ENV,
    BLOG_SHOW_DRAFTS: process.env.BLOG_SHOW_DRAFTS,
  },
): boolean {
  return env.NODE_ENV === "development" || env.BLOG_SHOW_DRAFTS === "1";
}

/** Posts a visitor may see, newest first. */
export function visiblePosts(
  posts: readonly PostMeta[] = POSTS,
  drafts: boolean = showDrafts(),
): PostMeta[] {
  return posts
    .filter((p) => p.published || drafts)
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

export function findVisiblePost(
  slug: string,
  posts: readonly PostMeta[] = POSTS,
  drafts: boolean = showDrafts(),
): PostMeta | undefined {
  return visiblePosts(posts, drafts).find((p) => p.slug === slug);
}

/** "3 Dec 2026" (UTC). */
export function postDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
