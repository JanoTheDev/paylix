"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_GROUPS } from "@/lib/nav";
import { cn } from "@/lib/utils";

export function NavLinks({ onNavigate, className }: { onNavigate?: () => void; className?: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Pages" className={className}>
      {NAV_GROUPS.map(({ group, items }) => (
        <div key={group} className="pt-4 first:pt-0">
          <span className="px-3 text-xs font-medium uppercase tracking-wider text-foreground-muted/60">
            {group}
          </span>
          <div className="mt-1 space-y-0.5">
            {items.map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                onClick={onNavigate}
                aria-current={pathname === href ? "page" : undefined}
                className={cn(
                  "flex h-11 items-center rounded-md px-3 text-sm transition-colors lg:h-9",
                  pathname === href
                    ? "bg-primary/10 text-primary"
                    : "text-foreground-muted hover:bg-surface-2 hover:text-foreground",
                )}
              >
                {label}
              </Link>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}
