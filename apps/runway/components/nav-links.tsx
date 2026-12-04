"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export const NAV = [
  { href: "/locks", label: "Exposure" },
  { href: "/new", label: "New lock" },
  { href: "/schedule", label: "Schedule" },
  { href: "/auto-hedge", label: "Auto-hedge" },
  { href: "/account", label: "Account" },
];

function isActive(path: string, href: string) {
  return path === href || path.startsWith(`${href}/`);
}

/** The app's navigation; `variant="bar"` is the row under the header on small screens. */
export function NavLinks({ variant = "header" }: { variant?: "header" | "bar" }) {
  const path = usePathname();
  return (
    <>
      {NAV.map((n) => (
        <Link
          key={n.href}
          href={n.href}
          aria-current={isActive(path, n.href) ? "page" : undefined}
          className={
            variant === "bar"
              ? `py-3 text-[13px] transition-colors ${isActive(path, n.href) ? "text-ink" : "text-ink-muted hover:text-ink"}`
              : `transition-colors ${isActive(path, n.href) ? "text-ink" : "hover:text-ink"}`
          }
        >
          {n.label}
        </Link>
      ))}
    </>
  );
}
