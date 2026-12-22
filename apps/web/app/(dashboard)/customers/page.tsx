import { customers, payments, subscriptions } from "@paylix/db/schema";
import { and, eq, exists, gt, ilike, inArray, isNotNull, isNull, notExists, or, type SQL, sql } from "drizzle-orm";
import { isUuid } from "@/app/api/_shared/pagination";
import { db } from "@/lib/db";
import { contains, readListPage, type SearchParams } from "@/lib/list-page";
import { type Ctx, orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import CustomersView from "./customers-view";

type Status = (typeof subscriptions.$inferSelect)["status"];

/** The groups above the list. */
function groupFilter(ctx: Ctx, group: string | null): SQL | undefined {
  const has = (...status: Status[]) =>
    db
      .select({ one: sql`1` })
      .from(subscriptions)
      .where(
        and(
          orgScope(subscriptions, ctx),
          eq(subscriptions.customerId, customers.id),
          inArray(subscriptions.status, status),
        ),
      );
  if (group === "deleted") return isNotNull(customers.deletedAt);
  const present = isNull(customers.deletedAt);
  if (group === "subscribers") return and(present, exists(has("active")));
  if (group === "past-due") return and(present, exists(has("past_due")));
  if (group === "one-time") {
    return and(
      present,
      notExists(has("active", "trialing", "past_due", "paused")),
      exists(
        db
          .select({ one: sql`1` })
          .from(payments)
          .where(
            and(
              eq(payments.customerId, customers.id),
              eq(payments.status, "confirmed"),
              gt(payments.amount, 0),
            ),
          ),
      ),
    );
  }
  return present;
}

export default async function CustomersPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(customers, ctx);
  const list = await readListPage("/customers", searchParams, customers, scope);
  const like = contains(list.q);

  // Named in full: a subquery would otherwise read `id` as its own.
  const mine = sql`"customers"."id"`;
  const found = await db
    .select({
      id: customers.id,
      customerId: customers.customerId,
      firstName: customers.firstName,
      lastName: customers.lastName,
      email: customers.email,
      walletAddress: customers.walletAddress,
      source: customers.source,
      createdAt: customers.createdAt,
      spentCents: sql<number>`(select coalesce(sum(amount - refunded_cents), 0) from payments where customer_id = ${mine} and status = 'confirmed')`.mapWith(Number),
      paymentCount: sql<number>`(select count(*) from payments where customer_id = ${mine})`.mapWith(Number),
      lastPayment: sql<Date | null>`(select max(created_at) from payments where customer_id = ${mine})`.mapWith(payments.createdAt),
      states: sql<string[]>`array(select distinct status::text from subscriptions where customer_id = ${mine})`,
    })
    .from(customers)
    .where(
      and(
        scope,
        list.page.where,
        groupFilter(ctx, list.params.get("group")),
        list.q
          ? or(
              ilike(customers.email, like),
              ilike(customers.customerId, like),
              ilike(customers.walletAddress, like),
              ilike(sql`concat_ws(' ', ${customers.firstName}, ${customers.lastName})`, like),
              isUuid(list.q) ? eq(customers.id, list.q) : undefined,
            )
          : undefined,
      ),
    )
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);
  const { rows, paging } = list.finish(found);
  return (
    <CustomersView
      rows={rows.map(({ firstName, lastName, ...row }) => ({
        ...row,
        name: [firstName, lastName].filter(Boolean).join(" ") || row.email || row.customerId,
      }))}
      paging={paging}
      filtered={list.q !== "" || list.params.has("group")}
    />
  );
}
