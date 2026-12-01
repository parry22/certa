"use client";

import { useEffect, useState } from "react";

/** The infrastructure as one sentence; one name at a time is lit. */
export function BuiltOn({ lead, names }: { lead: string; names: string[] }) {
  const [lit, setLit] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setLit((n) => (n + 1) % names.length), 2000);
    return () => clearInterval(t);
  }, [names.length]);
  return (
    <section className="section builton" aria-labelledby="builton-title">
      <h2 id="builton-title" className="sr-only">
        Infrastructure
      </h2>
      <p className="builton__text">
        <span className="builton__lead">{lead} </span>
        {names.map((n, i) => (
          <span key={n} className={i === lit ? "is-lit" : undefined}>
            {n}
            {i < names.length - 1 ? ", " : "."}
          </span>
        ))}
      </p>
    </section>
  );
}
