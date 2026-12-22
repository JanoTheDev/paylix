import { unmatchedEvents } from "@paylix/db/schema";
import { and } from "drizzle-orm";
import { db } from "@/lib/db";
import { readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import UnmatchedView from "./unmatched-view";

export default async function UnmatchedPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(unmatchedEvents, ctx);
  const list = await readListPage("/payments/unmatched", searchParams, unmatchedEvents, scope);
  // Not the stored reason: it is written for whoever runs the server.
  const found = await db
    .select({
      id: unmatchedEvents.id,
      event: unmatchedEvents.eventType,
      networkKey: unmatchedEvents.networkKey,
      txHash: unmatchedEvents.txHash,
      status: unmatchedEvents.status,
      createdAt: unmatchedEvents.createdAt,
    })
    .from(unmatchedEvents)
    .where(and(scope, list.page.where))
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);
  return <UnmatchedView {...list.finish(found)} />;
}
