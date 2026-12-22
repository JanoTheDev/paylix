"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/input";
import { setTo, useListChange } from "./use-list-change";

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
  const params = useSearchParams();
  const { pending, change } = useListChange();
  const current = params.get(param) ?? "";
  const [text, setText] = useState(current);
  const [seen, setSeen] = useState(current);
  // What the address says, or will say once the last search is answered.
  const [asked, setAsked] = useState(current);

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
    // Not before the last search is answered: its words would come back into the field.
    if (wanted === asked || pending) return;
    const timer = setTimeout(() => {
      setAsked(wanted);
      change((next) => {
        for (const name of resets) next.delete(name);
        setTo(param, wanted)(next);
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [text, asked, pending, param, resets, change]);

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
