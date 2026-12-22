"use client";

import { useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/input";

interface SearchFieldProps {
  /** Said to screen readers and shown while empty: "Search payments". */
  label: string;
  /** The address parameter the page reads the search from. */
  param?: string;
  /** Parameters that belong to the old result, such as the page cursor. */
  resets?: readonly string[];
}

const NO_PARAMS: readonly string[] = [];

/**
 * Search over everything on the server, not only the rows on screen: the words
 * go into the address and the page answers them.
 */
export function SearchField({
  label,
  param = "q",
  resets = NO_PARAMS,
}: SearchFieldProps) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const current = params.get(param) ?? "";
  const [text, setText] = useState(current);
  const [seen, setSeen] = useState(current);
  // What the address says, or will say once the last search is answered.
  const [asked, setAsked] = useState(current);
  const [pending, startTransition] = useTransition();

  // Follow the address when it changes by itself (Back, a cleared filter), but
  // not over what is being typed.
  if (seen !== current) {
    setSeen(current);
    if (current !== asked) {
      setAsked(current);
      if (text.trim() === asked) setText(current);
    }
  }

  useEffect(() => {
    const wanted = text.trim();
    // One search at a time: a late answer to an older one would replace the
    // rows of the newer one, whatever the address says.
    if (wanted === asked || pending) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(params);
      for (const name of resets) next.delete(name);
      if (wanted) next.set(param, wanted);
      else next.delete(param);
      setAsked(wanted);
      startTransition(() =>
        router.replace(next.size > 0 ? `${pathname}?${next}` : pathname, { scroll: false }),
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [text, asked, pending, params, param, resets, pathname, router]);

  return (
    <Input
      type="search"
      aria-label={label}
      aria-busy={pending}
      placeholder={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
    />
  );
}
