"use client";

import { Menu, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { NavLinks } from "./nav-links";
import { SearchDialog } from "./search-dialog";

export function MobileNav() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <>
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-background px-4 lg:hidden">
        <Link href="/" onClick={() => setOpen(false)} className="text-base font-semibold">
          Paylix Docs
        </Link>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={open ? "Close navigation" : "Open navigation"}
          className="inline-flex size-11 items-center justify-center rounded-lg text-foreground-muted hover:bg-surface-2 hover:text-foreground"
        >
          {open ? <X size={20} /> : <Menu size={20} />}
        </button>
      </header>
      {open && (
        <div className="fixed inset-0 top-14 z-20 overflow-y-auto bg-background lg:hidden">
          <div className="border-b border-border px-4 py-3">
            <SearchDialog onNavigate={() => setOpen(false)} />
          </div>
          <NavLinks onNavigate={() => setOpen(false)} className="px-2 py-4" />
        </div>
      )}
    </>
  );
}
