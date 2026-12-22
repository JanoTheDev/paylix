import type { ReactNode } from "react";
import { slugify } from "@/lib/slugify";

interface SectionHeadingProps {
  /** Needed when the text is not a plain string or is used twice on a page. */
  id?: string;
  children: ReactNode;
}

function anchor(id: string | undefined, children: ReactNode) {
  return id ?? (typeof children === "string" ? slugify(children) : undefined);
}

export function SectionHeading({ id, children }: SectionHeadingProps) {
  return (
    <h2
      id={anchor(id, children)}
      className="mt-14 mb-5 scroll-mt-20 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]"
    >
      {children}
    </h2>
  );
}

export function SubsectionHeading({ id, children }: SectionHeadingProps) {
  return (
    <h3
      id={anchor(id, children)}
      className="mt-10 mb-3 scroll-mt-20 text-base font-semibold [overflow-wrap:anywhere]"
    >
      {children}
    </h3>
  );
}
