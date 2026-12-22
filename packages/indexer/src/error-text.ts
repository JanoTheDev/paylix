import { DrizzleQueryError } from "drizzle-orm";
import { BaseError } from "viem";

/**
 * An error in a form that may be logged and stored. viem puts the RPC address,
 * which often holds a key, in its long message; drizzle puts the query and its
 * values there.
 */
export function errorText(err: unknown): string {
  let text: string;
  if (err instanceof BaseError) text = err.shortMessage;
  else if (err instanceof DrizzleQueryError) {
    text = `Database: ${err.cause?.message ?? "query failed"}`;
  } else text = err instanceof Error ? err.message : String(err);
  return text.replace(/\b(?:https?|wss?):\/\/\S+/gi, "[address]").slice(0, 500);
}
