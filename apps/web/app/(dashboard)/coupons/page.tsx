import { coupons } from "@paylix/db/schema";
import { and, ilike } from "drizzle-orm";
import { db } from "@/lib/db";
import { contains, readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import CouponsView from "./coupons-view";

export default async function CouponsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(coupons, ctx);
  const list = await readListPage("/coupons", searchParams, coupons, scope);
  const found = await db
    .select({
      id: coupons.id,
      code: coupons.code,
      type: coupons.type,
      percentOff: coupons.percentOff,
      amountOffCents: coupons.amountOffCents,
      duration: coupons.duration,
      durationInCycles: coupons.durationInCycles,
      maxRedemptions: coupons.maxRedemptions,
      redemptionCount: coupons.redemptionCount,
      redeemBy: coupons.redeemBy,
      firstTimeCustomerOnly: coupons.firstTimeCustomerOnly,
      isActive: coupons.isActive,
      createdAt: coupons.createdAt,
    })
    .from(coupons)
    .where(and(scope, list.page.where, list.q ? ilike(coupons.code, contains(list.q)) : undefined))
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);
  return <CouponsView {...list.finish(found)} searched={list.q !== ""} />;
}
