import { blocklistEntries } from "@paylix/db/schema";
import { and, ilike } from "drizzle-orm";
import { db } from "@/lib/db";
import { contains, readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect, hasRole } from "@/lib/require-active-org";
import BlocklistView from "./blocklist-view";

export default async function BlocklistPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(blocklistEntries, ctx);
  const list = await readListPage("/blocklist", searchParams, blocklistEntries, scope);
  const found = await db
    .select({
      id: blocklistEntries.id,
      type: blocklistEntries.type,
      value: blocklistEntries.value,
      reason: blocklistEntries.reason,
      createdAt: blocklistEntries.createdAt,
    })
    .from(blocklistEntries)
    .where(
      and(
        scope,
        list.page.where,
        list.q ? ilike(blocklistEntries.value, contains(list.q)) : undefined,
      ),
    )
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);
  return (
    <BlocklistView {...list.finish(found)} searched={list.q !== ""} canManage={hasRole(ctx)} />
  );
}
