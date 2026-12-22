import Link from "next/link";
import { Children, type ReactNode } from "react";
import { readSample } from "@/lib/samples";
import { CodeBlock } from "./code-block";
import {
  DocTable,
  DocTableBody,
  DocTableCell,
  DocTableHead,
  DocTableHeader,
  DocTableRow,
} from "./doc-table";

const LINK = "font-medium text-primary underline underline-offset-2";

/** `code`, **bold** and [links](/path) inside plain text; anything else as it is. */
export function rich(children: ReactNode): ReactNode {
  return Children.map(children, (child) =>
    typeof child === "string"
      ? child.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/).map((part, i) => {
          if (i % 2 === 0) return part;
          if (part.startsWith("`"))
            return (
              <code
                // biome-ignore lint/suspicious/noArrayIndexKey: the text never changes order
                key={i}
                className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[13px] text-primary [overflow-wrap:anywhere]"
              >
                {part.slice(1, -1)}
              </code>
            );
          if (part.startsWith("*"))
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the text never changes order
              <strong key={i} className="font-semibold text-foreground">
                {part.slice(2, -2)}
              </strong>
            );
          const [, label, href] = part.match(/^\[(.+)\]\((.+)\)$/) as RegExpMatchArray;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the text never changes order
            <Link key={i} href={href} className={LINK}>
              {rich(label)}
            </Link>
          );
        })
      : child,
  );
}

export function P({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 text-sm leading-relaxed text-foreground-muted">{rich(children)}</p>
  );
}

export function List({ items, ordered }: { items: ReactNode[]; ordered?: boolean }) {
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag
      className={`my-4 space-y-2 pl-5 text-sm leading-relaxed text-foreground-muted ${ordered ? "list-decimal" : "list-disc"}`}
    >
      {items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the text never changes order
        <li key={i}>{rich(item)}</li>
      ))}
    </Tag>
  );
}

/** The first column holds names: it is searchable. */
export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <DocTable>
      <DocTableHead>
        <DocTableRow>
          {head.map((h) => (
            <DocTableHeader key={h}>{h}</DocTableHeader>
          ))}
        </DocTableRow>
      </DocTableHead>
      <DocTableBody>
        {rows.map((row, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows never change order
          <DocTableRow key={i}>
            {row.map((cell, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the cells never change order
              <DocTableCell key={j}>{rich(cell)}</DocTableCell>
            ))}
          </DocTableRow>
        ))}
      </DocTableBody>
    </DocTable>
  );
}

const LANGUAGES: Record<string, string> = { py: "python", rb: "ruby", svelte: "svelte", vue: "vue" };

export function Sample({ file, as }: { file: string; as?: string }) {
  const extension = file.split("#")[0].split(".").pop() as string;
  return (
    <CodeBlock language={LANGUAGES[extension] ?? extension} filename={as}>
      {readSample(file)}
    </CodeBlock>
  );
}
