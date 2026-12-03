import type { Metadata } from "next";
import Link from "next/link";
import { GUIDES } from "../../lib/guides";

export const metadata: Metadata = { title: "Guides" };

export default function Guides() {
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">Guides</h1>
      <ul className="mt-6 grid gap-4 sm:grid-cols-2">
        {GUIDES.map((g) => (
          <li key={g.slug}>
            <Link
              href={`/guides/${g.slug}`}
              className="block h-full rounded-lg border border-line bg-surface p-5 hover:border-accent-500"
            >
              <h2 className="font-semibold">{g.title}</h2>
              <p className="mt-2 text-sm text-ink-muted">{g.summary}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
