import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { productName } from "@certa/config";
import { BODIES } from "../../../content/blog/bodies";
import type { PostSlug } from "../../../content/blog/posts";
import { SiteFooter } from "../../../components/site-footer";
import { SiteHeader } from "../../../components/site-header";
import { findVisiblePost, postDate, visiblePosts } from "../../../lib/blog";

// Only visible posts are built; any other slug, drafts included in production, is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return visiblePosts().map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const post = findVisiblePost((await params).slug);
  if (!post) return {};
  return {
    title: post.title,
    description: post.summary,
    ...(post.published ? {} : { robots: { index: false, follow: false } }),
  };
}

export default async function PostPage({ params }: { params: Promise<{ slug: string }> }) {
  const post = findVisiblePost((await params).slug);
  if (!post) notFound();
  const name = productName();
  const { default: Body } = await BODIES[post.slug as PostSlug]();

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] pt-14 pb-12 text-white sm:pt-20 sm:pb-14">
        <article className="fyn-wrap max-w-3xl">
          <Link href="/blog" className="fyn-link-underline text-[13px]">
            <span>Blog</span>
          </Link>
          <p className="font-mono-ui mt-8 text-[11px] tracking-[0.12em] text-[#8c8c8c] uppercase">
            {postDate(post.date)}
            {post.published ? null : " · Draft, not published"}
          </p>
          <h1 className="fyn-h1 mt-4 text-white">{post.title}</h1>
          <div className="mt-8">
            <Body name={name} />
          </div>
        </article>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
