"use client";

import Image, { type StaticImageData } from "next/image";
import { useEffect, useState } from "react";

export interface Print {
  src: StaticImageData;
  alt: string;
}

/**
 * The hero's large print: three archival engravings of the same story (the Atlantic cable)
 * that crossfade slowly, like light shifting in a dark room. Pauses when the tab is hidden;
 * under reduced motion only the first print shows.
 */
export function CrossfadePrints({ prints }: { prints: Print[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let t: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      t = setInterval(() => setI((n) => (n + 1) % prints.length), 6000);
    };
    const onVis = () => {
      clearInterval(t);
      if (!document.hidden) start();
    };
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [prints.length]);
  return (
    <div className="print print--large">
      {prints.map((p, n) => (
        <Image
          key={p.alt}
          src={p.src}
          alt={n === i ? p.alt : ""}
          aria-hidden={n !== i}
          fill
          priority={n === 0}
          sizes="(max-width: 700px) 78vw, 34vw"
          className={n === i ? "is-on" : undefined}
        />
      ))}
    </div>
  );
}
