import { DrizzleQueryError } from "drizzle-orm";

/**
 * What a failed write may say in a log. Drizzle's own message holds the query
 * with every value in it; the database's reason is in the cause.
 */
export function queryErrorText(err: unknown): string {
  const reason = err instanceof DrizzleQueryError ? err.cause : err;
  return reason instanceof Error ? reason.message : "unknown error";
}
