"use client";

import { useEffect, useRef } from "react";

/**
 * A muted, looping background video that costs nothing until it is needed: nothing loads
 * up front (preload="none", the poster shows), it starts only once it scrolls into view,
 * pauses when it leaves, and never plays when the visitor prefers reduced motion.
 */
export function AmbientVideo({
  src,
  poster,
  className,
}: {
  src: string;
  poster: string;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!("IntersectionObserver" in window)) return;

    let visible = false;
    const sync = () => {
      if (visible && !reduce.matches) {
        video.play().catch(() => {
          // Autoplay refused (power saving, data saver): the poster stays.
        });
      } else {
        video.pause();
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting);
        sync();
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(video);
    reduce.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      reduce.removeEventListener("change", sync);
    };
  }, []);

  return (
    <video
      ref={ref}
      muted
      loop
      playsInline
      preload="none"
      poster={poster}
      className={className}
      aria-hidden="true"
      tabIndex={-1}
    >
      <source src={src} type="video/webm" />
    </video>
  );
}
