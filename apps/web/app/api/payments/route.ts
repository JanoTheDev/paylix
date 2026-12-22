import { customers, payments } from "@paylix/db/schema";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { paymentStatusSchema } from "@/lib/api-schemas/payments";
import { db } from "@/lib/db";
import { customerIdFilter } from "@/lib/find-customer";
import { orgScope } from "@/lib/org-scope";
import { listResponse, pageOf, readChoice, readPage } from "../_shared/pagination";
import { paymentMetadata } from "./metadata";

const MAX_METADATA_FILTERS = 10;

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const params = new URL(request.url).searchParams;
  const scope = orgScope(payments, caller);
  const status = readChoice(params, "status", paymentStatusSchema.options);
  if (!status.ok) return status.response;
  const page = await readPage(request, payments, scope);
  if (!page.ok) return page.response;

  const filters: (SQL | undefined)[] = [scope, page.value.where];
  if (status.value) filters.push(eq(payments.status, status.value));
  const customerId = params.get("customerId");
  if (customerId) filters.push(customerIdFilter(customerId));
  const wanted = new Map<string, string>();
  for (const [name, value] of params) {
    const key = /^metadata\[(.+)]$/.exec(name)?.[1];
    if (!key) continue;
    if (wanted.has(key) || wanted.size === MAX_METADATA_FILTERS) {
      return apiError(
        "validation_failed",
        `Filter on each metadata key once, and on ${MAX_METADATA_FILTERS} at most`,
      );
    }
    wanted.set(key, value);
  }
  if (wanted.size > 0) {
    // One comparison for all: the metadata is worked out per row.
    const json = JSON.stringify(Object.fromEntries(wanted));
    filters.push(sql`${paymentMetadata} @> ${json}::jsonb`);
  }

  const rows = await db
    .select({
      id: payments.id,
      amount: payments.amount,
      fee: payments.fee,
      status: payments.status,
      txHash: payments.txHash,
      chain: payments.chain,
      token: payments.token,
      productId: payments.productId,
      fromAddress: payments.fromAddress,
      toAddress: payments.toAddress,
      refundedCents: payments.refundedCents,
      metadata: paymentMetadata,
      livemode: payments.livemode,
      createdAt: payments.createdAt,
      customer: {
        id: customers.customerId,
        email: customers.email,
        firstName: customers.firstName,
        lastName: customers.lastName,
        walletAddress: customers.walletAddress,
      },
    })
    .from(payments)
    .innerJoin(customers, eq(payments.customerId, customers.id))
    .where(and(...filters))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const list = pageOf(rows, page.value);
  return listResponse(list.rows, list.hasMore);
});
