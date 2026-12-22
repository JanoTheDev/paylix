"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PAGES } from "@/lib/nav";

export function Pager() {
  const pathname = usePathname();
  const at = PAGES.findIndex((page) => page.href === pathname);
  if (at < 0) return null;
  const links = [
    { name: "Previous", page: PAGES[at - 1], className: "" },
    { name: "Next", page: PAGES[at + 1], className: "sm:col-start-2 sm:text-right" },
  ];
  return (
    <nav aria-label="Previous and next page" className="mt-16 grid gap-3 border-t border-border pt-6 sm:grid-cols-2">
      {links.map(
        ({ name, page, className }) =>
          page && (
            <Link
              key={name}
              href={page.href}
              className={`rounded-lg border border-border px-4 py-3 transition-colors hover:bg-surface-2 ${className}`}
            >
              <span className="block text-xs text-foreground-muted">{name}</span>
              <span className="text-sm font-medium text-foreground">{page.label}</span>
            </Link>
          ),
      )}
    </nav>
  );
}
