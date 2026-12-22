"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type MouseEvent, type ReactNode, useId, useState } from "react";
import { LIST_RESETS, setTo, useListChange } from "@/components/paykit/use-list-change";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export { LIST_RESETS };

function useFilter(name: string) {
  const params = useSearchParams();
  const { pending, change } = useListChange();
  const value = params.get(name) ?? "";
  // Shown until the address follows.
  const [picked, setPicked] = useState<string | null>(null);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setPicked(null);
  }
  return {
    value: picked ?? value,
    pending,
    set(next: string) {
      setPicked(next);
      change(setTo(name, next));
    },
  };
}

/** A plain click. Others open the link in a new tab, as every link does. */
const isPlain = (e: MouseEvent) =>
  e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

export function FilterSelect({
  name,
  label,
  all,
  options,
}: {
  name: string;
  label: string;
  /** The choice that filters nothing: "All statuses". */
  all: string;
  options: { value: string; label: string }[];
}) {
  const id = useId();
  const filter = useFilter(name);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs text-foreground-muted">
        {label}
      </Label>
      <select
        id={id}
        value={filter.value}
        aria-busy={filter.pending}
        onChange={(e) => filter.set(e.target.value)}
        className="h-9 max-w-56 rounded-md border border-border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <option value="">{all}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function FilterDay({ name, label }: { name: string; label: string }) {
  const id = useId();
  const filter = useFilter(name);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs text-foreground-muted">
        {label}
      </Label>
      <Input
        // A date field keeps half-typed days to itself, so it is not controlled.
        key={filter.value}
        id={id}
        type="date"
        defaultValue={filter.value}
        aria-busy={filter.pending}
        onBlur={(e) => e.target.value !== filter.value && filter.set(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="w-40 dark:[color-scheme:dark]"
      />
    </div>
  );
}

/** Both days are included, in UTC like all dates here. */
export function FilterDays() {
  return (
    <>
      <FilterDay name="from" label="From" />
      <FilterDay name="to" label="To" />
    </>
  );
}

/** One row of filters above a list, with a way back to the whole list. */
export function FilterBar({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { change } = useListChange();
  const filtered = [...params.keys()].some((name) => !LIST_RESETS.includes(name as never));
  return (
    <div className="flex flex-wrap items-end gap-3">
      {children}
      {filtered && (
        <Button variant="ghost" size="sm" asChild>
          <Link
            href={pathname}
            onClick={(e) => {
              if (!isPlain(e)) return;
              e.preventDefault();
              change((all) => {
                for (const name of [...all.keys()]) all.delete(name);
              }, "push");
            }}
          >
            Clear filters
          </Link>
        </Button>
      )}
    </div>
  );
}

/** Filters to pick with one click, as links, so they can be opened in a new tab. */
export function FilterChips({
  name,
  label,
  options,
}: {
  name: string;
  /** Said to screen readers. */
  label: string;
  /** The empty value is the whole list. */
  options: { value: string; label: string; count?: number }[];
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { pending, change } = useListChange();
  const current = params.get(name) ?? "";
  return (
    <nav aria-label={label} aria-busy={pending} className="flex flex-wrap items-center gap-1.5">
      {options.map((option) => {
        const active = current === option.value;
        const next = new URLSearchParams(params);
        for (const reset of LIST_RESETS) next.delete(reset);
        if (option.value) next.set(name, option.value);
        else next.delete(name);
        return (
          <Link
            key={option.value}
            href={next.size > 0 ? `${pathname}?${next}` : pathname}
            scroll={false}
            onClick={(e) => {
              if (!isPlain(e)) return;
              e.preventDefault();
              change(setTo(name, option.value), "push");
            }}
            aria-current={active ? "true" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "border-primary/50 bg-primary/10 text-foreground"
                : "border-border text-foreground-muted hover:border-border-strong hover:text-foreground",
            )}
          >
            {option.label}
            {option.count !== undefined && (
              <span className="rounded-full bg-surface-2 px-1.5 font-mono text-[10px] tabular-nums text-foreground-muted">
                {option.count.toLocaleString("en-US")}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
