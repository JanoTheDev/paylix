import Link from "next/link";
import { NavLinks } from "./nav-links";
import { SearchDialog } from "./search-dialog";

export function Sidebar() {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-sidebar-border bg-sidebar lg:flex">
      <div className="flex h-14 shrink-0 items-center border-b border-sidebar-border px-5">
        <Link href="/" className="text-sm font-semibold tracking-tight text-foreground">
          Paylix Docs
        </Link>
      </div>
      <div className="border-b border-sidebar-border px-3 py-3">
        <SearchDialog shortcut />
      </div>
      <NavLinks className="flex-1 overflow-y-auto px-2 py-3" />
    </aside>
  );
}
