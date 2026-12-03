import Link from "next/link";

export default function NotFound() {
  return (
    <main className="fyn-wrap flex min-h-[60dvh] flex-col items-start justify-center gap-4 py-16">
      <span className="eyebrow">Not found</span>
      <h1 className="fyn-h2 text-ink">Nothing here.</h1>
      <p className="text-[15px] text-ink-muted">
        The page or object does not exist in this organisation.
      </p>
      <Link href="/overview" className="fyn-pill-light">
        Back to the dashboard
      </Link>
    </main>
  );
}
