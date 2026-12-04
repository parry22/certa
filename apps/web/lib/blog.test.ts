import { describe, expect, it } from "vitest";
import { POSTS, type PostMeta } from "../content/blog/posts";
import { findVisiblePost, showDrafts, visiblePosts } from "./blog";

const posts: PostMeta[] = [
  { slug: "old", title: "Old", summary: "", date: "2026-01-01", published: true },
  { slug: "draft", title: "Draft", summary: "", date: "2026-12-01", published: false },
  { slug: "new", title: "New", summary: "", date: "2026-06-01", published: true },
];

describe("blog draft filter (W12)", () => {
  it("hides drafts unless drafts are shown, newest first", () => {
    expect(visiblePosts(posts, false).map((p) => p.slug)).toEqual(["new", "old"]);
    expect(visiblePosts(posts, true).map((p) => p.slug)).toEqual(["draft", "new", "old"]);
  });

  it("finds a draft only when drafts are shown", () => {
    expect(findVisiblePost("draft", posts, false)).toBeUndefined();
    expect(findVisiblePost("draft", posts, true)?.title).toBe("Draft");
    expect(findVisiblePost("new", posts, false)?.title).toBe("New");
  });

  it("shows drafts in next dev or with BLOG_SHOW_DRAFTS=1 only", () => {
    expect(showDrafts({ NODE_ENV: "development" })).toBe(true);
    expect(showDrafts({ NODE_ENV: "production", BLOG_SHOW_DRAFTS: "1" })).toBe(true);
    expect(showDrafts({ NODE_ENV: "production" })).toBe(false);
    expect(showDrafts({ NODE_ENV: "production", BLOG_SHOW_DRAFTS: "true" })).toBe(false);
    expect(showDrafts({ NODE_ENV: "test" })).toBe(false);
  });

  it("publishes both posts, approved by the owner on 4 Dec 2026 (D7)", () => {
    expect(POSTS.map((p) => [p.slug, p.published])).toEqual([
      ["why-stablecoin-businesses-need-fx-certainty", true],
      ["how-weaveos-hedges-your-lock", true],
    ]);
    expect(
      visiblePosts(POSTS, false)
        .map((p) => p.slug)
        .sort(),
    ).toEqual(["how-weaveos-hedges-your-lock", "why-stablecoin-businesses-need-fx-certainty"]);
  });
});
