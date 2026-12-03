"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { track, type Cta } from "../lib/analytics";

/**
 * A call to action that counts its clicks as `cta_clicked` (W10). Internal paths use
 * next/link; anything else is a plain anchor. Navigation is never delayed or blocked.
 */
export function TrackedLink({
  cta,
  href,
  onClick,
  ...rest
}: { cta: Cta; href: string } & Omit<ComponentProps<"a">, "href">) {
  const handle: ComponentProps<"a">["onClick"] = (e) => {
    track("cta_clicked", { cta });
    onClick?.(e);
  };
  return href.startsWith("/") ? (
    <Link href={href} onClick={handle} {...rest} />
  ) : (
    <a href={href} onClick={handle} {...rest} />
  );
}
