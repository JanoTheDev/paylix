import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasBearer } from "@/lib/api-auth";
import { apiError } from "@/lib/api-error";
import { serviceBalance } from "@/lib/system-status";
import { GET as indexerStatus } from "../indexer-status/route";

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
    serviceBalance(process.env.KEEPER_PRIVATE_KEY),
  ]);
  return NextResponse.json({ indexerOnline: indexer.online === true, relayer, keeper });
}
