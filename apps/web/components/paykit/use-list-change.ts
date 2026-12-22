"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

/** A list starts at its newest rows again when a filter changes. */
export const LIST_RESETS = ["starting_after"] as const;

type Change = (params: URLSearchParams) => void;

// Shared by the search and all filters of the page. One change at a time: Next puts a late
// answer to an older one in place of the newer rows, whatever the address says.
let running = false;
let waiting: Change[] = [];

/**
 * Changes the address of a list. What is picked or typed before the last answer
 * came waits for it and is then added.
 */
export function useListChange() {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  function run(changes: Change[], how: "push" | "replace") {
    running = true;
    const next = new URLSearchParams(window.location.search);
    for (const reset of LIST_RESETS) next.delete(reset);
    for (const change of changes) change(next);
    startTransition(() =>
      router[how](next.size > 0 ? `${pathname}?${next}` : pathname, { scroll: false }),
    );
  }

  useEffect(() => {
    if (!pending) return;
    return () => {
      running = false;
    };
  }, [pending]);
  // After every render, so also after the one that ends a change.
  useEffect(() => {
    if (pending || running || waiting.length === 0) return;
    const changes = waiting;
    waiting = [];
    run(changes, "replace");
  });
  // Nothing that waits may move the page that comes next.
  useEffect(
    () => () => {
      waiting = [];
    },
    [],
  );

  return {
    pending,
    change(change: Change, how: "push" | "replace" = "replace") {
      if (running) waiting.push(change);
      else run([change], how);
    },
  };
}

/** One value of the address. Empty takes it out. */
export const setTo =
  (name: string, value: string): Change =>
  (params) => {
    if (value) params.set(name, value);
    else params.delete(name);
  };
