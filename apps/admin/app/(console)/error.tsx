"use client";

import { useEffect } from "react";
import { Button } from "@certa/ui";

export default function ConsoleError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <section role="alert" className="max-w-xl">
      <span className="eyebrow">Something went wrong</span>
      <h1 className="fyn-h2 mt-4 text-ink">This page could not load.</h1>
      <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
        The console hit an unexpected error. Try again; if it keeps happening, check the admin
        console&apos;s server logs.
      </p>
      <Button className="mt-6" onClick={() => retry()}>
        Try again
      </Button>
    </section>
  );
}
