import type { Metadata } from "next";
import { changelog } from "../../lib/content";

export const metadata: Metadata = { title: "Changelog" };
export const dynamic = "force-static";

export default function Changelog() {
  return (
    <article className="prose-docs max-w-3xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Changelog</h1>
      {changelog().map((r) => (
        <section key={r.version}>
          <h2 id={r.version}>
            {r.version} <span className="text-sm font-normal text-ink-muted">{r.date}</span>
          </h2>
          <ul>
            {r.items.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </section>
      ))}
    </article>
  );
}
