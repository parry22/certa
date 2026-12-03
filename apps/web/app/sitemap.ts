import type { MetadataRoute } from "next";
import { visiblePosts } from "../lib/blog";
import { PAGES, siteUrl } from "../lib/routes";

/** Every page plus published posts. Drafts never appear, even in a review build. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return [
    ...PAGES.map((path) => ({ url: `${base}${path === "/" ? "" : path}` })),
    ...visiblePosts(undefined, false).map((p) => ({
      url: `${base}/blog/${p.slug}`,
      lastModified: p.date,
    })),
  ];
}
