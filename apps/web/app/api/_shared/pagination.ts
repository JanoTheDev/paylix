import { and, asc, desc, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { db } from "@/lib/db";

/**
 * Paging and filters, the same for every list:
 *
 *   ?limit=50&starting_after=<id of the last row>&created_after=<ISO>&created_before=<ISO>
 *
 * `created_after` is inclusive and `created_before` is not, so two months in a
 * row share no payment. Lists that answer an object say `has_more`; lists that
 * answer a bare array, and all others too, say it in `X-Paylix-Has-More`.
 */

export const MAX_PAGE_SIZE = 100;
const HAS_MORE_HEADER = "X-Paylix-Has-More";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres answers any other id with an error. Use it to answer 404 instead. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export type Read<T> = { ok: true; value: T } | { ok: false; response: NextResponse };

const refuse = (message: string) =>
  ({ ok: false, response: apiError("validation_failed", message, 400) }) as const;

/** A query parameter that must be one of `allowed`, for example a status. */
export function readChoice<T extends string>(
  params: URLSearchParams,
  name: string,
  allowed: readonly T[],
): Read<T | undefined> {
  const value = params.get(name);
  if (!value) return { ok: true, value: undefined };
  if (!(allowed as readonly string[]).includes(value)) {
    return refuse(`${name} must be one of: ${allowed.join(", ")}`);
  }
  return { ok: true, value: value as T };
}

export interface Page {
  limit: number;
  where: SQL | undefined;
  orderBy: SQL[];
}

type Listed = PgTable & { id: PgColumn; createdAt: PgColumn };

/**
 * Reads the paging parameters for a list of `table`. Fetch `limit + 1` rows
 * with the returned `where` and `orderBy`, then hand them to `pageOf`.
 *
 * `scope` must be the list's own team and mode filter: a cursor from another
 * team is then as unknown as one that never existed.
 */
export async function readPage(
  request: Request,
  table: Listed,
  scope: SQL,
  options: {
    /** Rows when no limit is given, and the most a caller can ask for. */
    fallback?: number;
    max?: number;
    /** The column the list is sorted by. */
    by?: PgColumn;
    oldestFirst?: boolean;
  } = {},
): Promise<Read<Page>> {
  const params = new URL(request.url).searchParams;
  const max = options.max ?? MAX_PAGE_SIZE;
  const by = options.by ?? table.createdAt;

  let limit = options.fallback ?? MAX_PAGE_SIZE;
  const rawLimit = params.get("limit");
  if (rawLimit !== null) {
    if (!/^[1-9]\d{0,8}$/.test(rawLimit)) {
      return refuse(`limit must be a whole number from 1 to ${max}`);
    }
    limit = Math.min(Number(rawLimit), max);
  }

  const filters: SQL[] = [];
  for (const [name, compare] of [
    ["created_after", gte],
    ["created_before", lt],
  ] as const) {
    const raw = params.get(name);
    if (raw === null) continue;
    const date = /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(raw) ? new Date(raw) : null;
    const year = date?.getUTCFullYear() ?? Number.NaN;
    // Postgres reads other years differently, or not at all.
    if (!date || !(year >= 1 && year <= 9999)) {
      return refuse(`${name} must be a date such as 2026-01-31 or 2026-01-31T12:00:00Z`);
    }
    filters.push(compare(by, date));
  }

  const cursor = params.get("starting_after");
  if (cursor !== null) {
    const known =
      isUuid(cursor) &&
      (await db
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.id, cursor), scope))
        .limit(1));
    if (!known || known.length === 0) {
      return refuse("starting_after must be the id of a row in this list");
    }
    // Compared inside Postgres: a JavaScript date drops the microseconds, and
    // rows would be skipped or repeated.
    const position = sql`(select ${by}, ${table.id} from ${table} where ${table.id} = ${cursor})`;
    filters.push(
      options.oldestFirst
        ? sql`(${by}, ${table.id}) > ${position}`
        : sql`(${by}, ${table.id}) < ${position}`,
    );
  }

  const direction = options.oldestFirst ? asc : desc;
  return {
    ok: true,
    value: {
      limit,
      where: filters.length > 0 ? and(...filters) : undefined,
      orderBy: [direction(by), direction(table.id)],
    },
  };
}

/** Cuts the extra row off again. */
export function pageOf<T>(rows: T[], page: Page): { rows: T[]; hasMore: boolean } {
  return { rows: rows.slice(0, page.limit), hasMore: rows.length > page.limit };
}

/** A list answer: the bare array, or `{ [key]: rows, has_more }`. */
export function listResponse(rows: unknown[], hasMore: boolean, key?: string): NextResponse {
  return NextResponse.json(key ? { [key]: rows, has_more: hasMore } : rows, {
    headers: { [HAS_MORE_HEADER]: String(hasMore) },
  });
}
