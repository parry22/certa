"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@certa/ui";

const LINKS = [
  { href: "/", label: "Overview" },
  { href: "/reconciliation", label: "Reconciliation" },
  { href: "/interest", label: "Waitlists and demos" },
] as const;

export function NavLinks({ className }: { className?: string }) {
  const pathname = usePathname();
  return (
    <>
      {LINKS.map((l) => {
        const active = l.href === "/" ? pathname === "/" : pathname.startsWith(l.href);
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "whitespace-nowrap transition-colors duration-150 hover:text-ink",
              active ? "text-ink" : "text-ink-muted",
              className,
            )}
          >
            {l.label}
          </Link>
        );
      })}
    </>
  );
}
