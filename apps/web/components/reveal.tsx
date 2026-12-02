"use client";

import { useEffect } from "react";

/**
 * Staggered entrances: every `.rise` element fades and rises once as it enters the
 * viewport; `.bars` start growing. Content is visible without script (see globals.css).
 */
export function Reveal() {
  useEffect(() => {
    // A silent loop is decoration: under reduced motion it stays on its poster frame.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      document.querySelectorAll("video").forEach((v) => {
        v.pause();
        v.removeAttribute("autoplay");
      });
    }
    const els = document.querySelectorAll<HTMLElement>(".rise, .bars");
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("is-in");
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return null;
}
