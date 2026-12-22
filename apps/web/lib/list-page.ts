import type { SQL } from "drizzle-orm";
import { type Page, pageOf, readPage } from "@/app/api/_shared/pagination";

export const PAGE_ROWS = 50;

/** What Next hands to a page. */
export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `from` and `to` are the days a merchant picked, both included, in UTC like
 * every date on the screen. Anything that is not a day counts as not picked.
 */
export function readDays(params: URLSearchParams): { from?: Date; before?: Date } {
  const read = (name: string, plusDays: number) => {
    const raw = params.get(name) ?? "";
    const date = DAY.test(raw) ? new Date(`${raw}T00:00:00Z`) : null;
    if (!date || Number.isNaN(date.getTime()) || date.getUTCFullYear() < 1) return undefined;
    date.setUTCDate(date.getUTCDate() + plusDays);
    return date.getUTCFullYear() > 9999 ? undefined : date;
  };
  return { from: read("from", 0), before: read("to", 1) };
}

/** The search of a list, or empty. */
export function readSearch(params: URLSearchParams): string {
  // Postgres cannot take a NUL.
  return (params.get("q") ?? "").replaceAll("\0", "").trim().slice(0, 200);
}

/** The words of a search as an ILIKE pattern that finds them anywhere. */
export function contains(words: string): string {
  return `%${words.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
}

export interface ListPage {
  /** The address as it was asked for, one value per name. */
  params: URLSearchParams;
  /** The search, or empty. */
  q: string;
  page: Page;
  /** The address of a file with the same filters, over all pages. */
  fileHref: (path: string) => string;
  /** Cuts the extra row off and says where the neighbouring pages are. */
  finish: <T extends { id: string }>(
    rows: T[],
  ) => { rows: T[]; paging: { olderHref: string | null; newestHref: string | null } };
}

/**
 * Reads the address of a dashboard list. The rules are those of the API's
 * lists. An address nobody can answer, such as an old bookmark to a row that is
 * gone, shows the newest rows and not an error.
 */
export async function readListPage(
  path: string,
  searchParams: SearchParams,
  table: Parameters<typeof readPage>[1],
  scope: SQL,
  options: Pick<NonNullable<Parameters<typeof readPage>[3]>, "by"> = {},
): Promise<ListPage> {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    // Postgres cannot take a NUL.
    const text = (Array.isArray(value) ? value[0] : value)?.replaceAll("\0", "");
    if (text) params.set(name, text);
  }
  const { from, before } = readDays(params);

  const read = (cursor: string | null) => {
    const query = new URLSearchParams();
    if (cursor) query.set("starting_after", cursor);
    if (from) query.set("created_after", from.toISOString());
    if (before) query.set("created_before", before.toISOString());
    return readPage(new Request(`http://page/?${query}`), table, scope, {
      ...options,
      fallback: PAGE_ROWS,
    });
  };
  let page = await read(params.get("starting_after"));
  if (!page.ok) {
    params.delete("starting_after");
    page = await read(null);
  }
  if (!page.ok) throw new Error("a list without a cursor cannot be refused");
  const { value } = page;

  const href = (cursor: string | null, to = path) => {
    const next = new URLSearchParams(params);
    next.delete("starting_after");
    if (cursor) next.set("starting_after", cursor);
    return next.size > 0 ? `${to}?${next}` : to;
  };
  return {
    params,
    q: readSearch(params),
    page: value,
    fileHref: (to) => href(null, to),
    finish(found) {
      const { rows, hasMore } = pageOf(found, value);
      return {
        rows,
        paging: {
          olderHref: hasMore ? href(rows[rows.length - 1].id) : null,
          newestHref: params.has("starting_after") ? href(null) : null,
        },
      };
    },
  };
}
