import { systemStatus } from "@paylix/db/schema";
import { like } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasBearer } from "@/lib/api-auth";
import { apiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { serviceBalance } from "@/lib/system-status";
import { GET as indexerStatus } from "../indexer-status/route";

/** Only the indexer has the keeper's key, and it does not start without one. */
async function keeperBalance() {
  const rows = await db
    .select({ value: systemStatus.value })
    .from(systemStatus)
    .where(like(systemStatus.key, "keeper\\_balance\\_low\\_fired:%"));
  return { configured: true, low: rows.some((row) => row.value === "true") };
}

/** Everything the dashboard's status line shows, in one answer. */
export async function GET(request: Request) {
  const requestHeaders = await headers();
  // A request that shows a key does not act with the cookie.
  const session = hasBearer(requestHeaders)
    ? null
    : await auth.api.getSession({ headers: requestHeaders });
  if (!session) return apiError("unauthorized", "Sign in first", 401);

  const [indexer, relayer, keeper] = await Promise.all([
    indexerStatus(new Request(new URL(request.url).origin)).then((r) => r.json()),
    serviceBalance(process.env.RELAYER_PRIVATE_KEY),
    keeperBalance(),
  ]);
  return NextResponse.json({ indexerOnline: indexer.online === true, relayer, keeper });
}
