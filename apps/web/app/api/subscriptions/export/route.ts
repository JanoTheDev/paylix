import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { subscriptions, subscriptionStatusEnum, customers, products } from "@paylix/db/schema";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { metadataCells } from "@/lib/csv";
import { readChoice } from "../../_shared/pagination";
import { csvFilename, csvStream } from "@/lib/csv-response";

export async function GET(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, livemode } = ctx;

  const url = new URL(request.url);
  const filters: SQL[] = [orgScope(subscriptions, { organizationId, livemode })];
  const status = readChoice(url.searchParams, "status", subscriptionStatusEnum.enumValues);
  if (!status.ok) return status.response;
  if (status.value) filters.push(eq(subscriptions.status, status.value));

  const read = (last: { at: string; id: string } | null, limit: number) =>
    db
      .select({
        at: sql<string>`${subscriptions.createdAt}::text`,
        id: subscriptions.id,
        onChainId: subscriptions.onChainId,
        status: subscriptions.status,
        intervalSeconds: subscriptions.intervalSeconds,
        subscriberAddress: subscriptions.subscriberAddress,
        networkKey: subscriptions.networkKey,
        tokenSymbol: subscriptions.tokenSymbol,
        currentPeriodStart: subscriptions.currentPeriodStart,
        currentPeriodEnd: subscriptions.currentPeriodEnd,
        nextChargeDate: subscriptions.nextChargeDate,
        trialEndsAt: subscriptions.trialEndsAt,
        metadata: subscriptions.metadata,
        productName: products.name,
        customerExternalId: customers.customerId,
        customerEmail: customers.email,
        createdAt: subscriptions.createdAt,
      })
      .from(subscriptions)
      .leftJoin(customers, eq(customers.id, subscriptions.customerId))
      .leftJoin(products, eq(products.id, subscriptions.productId))
      .where(
        and(
          ...filters,
          // Postgres' own text of the time: a JavaScript date drops the microseconds.
          last
            ? sql`(${subscriptions.createdAt}, ${subscriptions.id}) < (${last.at}::timestamptz, ${last.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
      .limit(limit);

  // The head of the file names every key, so they are read before the rows.
  const used = await db
    .selectDistinct({
      key: sql<string>`jsonb_object_keys(case when jsonb_typeof(${subscriptions.metadata}) = 'object' then ${subscriptions.metadata} else '{}' end)`,
    })
    .from(subscriptions)
    .where(and(...filters));
  const metaKeys = used.map((row) => row.key).sort();
  const header = [
    "id",
    "on_chain_id",
    "created_at",
    "status",
    "interval_seconds",
    "token",
    "chain",
    "subscriber_address",
    "product_name",
    "customer_id",
    "customer_email",
    "current_period_start",
    "current_period_end",
    "next_charge_date",
    "trial_ends_at",
    ...metaKeys.map((k) => `metadata.${k}`),
  ];

  return csvStream(csvFilename("subscriptions", livemode), header, read, (r) => [
    r.id,
    r.onChainId,
    r.createdAt,
    r.status,
    r.intervalSeconds,
    r.tokenSymbol,
    r.networkKey,
    r.subscriberAddress,
    r.productName,
    r.customerExternalId,
    r.customerEmail,
    r.currentPeriodStart,
    r.currentPeriodEnd,
    r.nextChargeDate,
    r.trialEndsAt,
    ...metadataCells(r.metadata, metaKeys),
  ]);
}
