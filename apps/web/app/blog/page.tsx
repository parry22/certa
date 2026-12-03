import type { Metadata } from "next";
import Link from "next/link";
import { productName } from "@certa/config";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { postDate, visiblePosts } from "../../lib/blog";

export const metadata: Metadata = {
  title: "Blog",
  description: "Notes on forward FX for stablecoin payments.",
};

export default function BlogPage() {
  const name = productName();
  const posts = visiblePosts();

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] pt-14 pb-12 text-white sm:pt-20 sm:pb-14">
        <div className="fyn-wrap max-w-3xl">
          <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
            Blog
          </span>
          <h1 className="fyn-h1 mt-4 text-white">
            Notes from {name}
            <span className="block text-[#8c8c8c]">Forward FX for stablecoin payments</span>
          </h1>

          {posts.length === 0 ? (
            <div className="fyn-card mt-12 rounded-2xl p-7 sm:p-8">
              <h2 className="text-xl font-medium text-white">No posts yet</h2>
            </div>
          ) : (
            <ul className="mt-12 space-y-4">
              {posts.map((p) => (
                <li key={p.slug}>
                  <Link
                    href={`/blog/${p.slug}`}
                    className="fyn-card block rounded-2xl p-7 transition-[border-color] duration-200 hover:border-white/25 sm:p-8"
                  >
                    <p className="font-mono-ui text-[11px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                      {postDate(p.date)}
                      {p.published ? null : " · Draft"}
                    </p>
                    <h2 className="mt-3 text-xl font-medium text-white">{p.title}</h2>
                    <p className="mt-2 text-[14px] leading-relaxed text-[#8c8c8c]">{p.summary}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
