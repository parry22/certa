"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@certa/ui";

const ITEMS = [
  { href: "/overview", label: "Overview" },
  { href: "/customers", label: "Customers" },
  { href: "/quote", label: "Quote" },
  { href: "/locks", label: "Locks" },
  { href: "/webhooks", label: "Webhooks" },
  { href: "/events", label: "Events" },
  { href: "/keys", label: "API keys" },
] as const;

/** The dashboard's sections. Wraps onto two lines on a phone instead of scrolling sideways. */
export function DashNav() {
  const path = usePathname();
  return (
    <nav aria-label="Dashboard" className="border-b border-line">
      <ul className="fyn-wrap flex flex-wrap gap-x-5 gap-y-1 py-2 text-[14px]">
        {ITEMS.map((i) => {
          const active = path === i.href || path.startsWith(`${i.href}/`);
          return (
            <li key={i.href}>
              <Link
                href={i.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex h-9 items-center border-b transition-colors",
                  active
                    ? "border-white text-ink"
                    : "border-transparent text-ink-muted hover:text-ink",
                )}
              >
                {i.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
