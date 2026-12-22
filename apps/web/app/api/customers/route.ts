import { randomBytes } from "node:crypto";
import { customers } from "@paylix/db/schema";
import { and, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { createCustomerSchema } from "@/lib/api-schemas/customers";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { parseJsonBody, parseWith } from "../_shared/http";
import { listResponse, pageOf, readPage } from "../_shared/pagination";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(customers, caller);
  const page = await readPage(request, customers, scope);
  if (!page.ok) return page.response;

  const rows = await db
    .select()
    .from(customers)
    .where(and(scope, isNull(customers.deletedAt), page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const list = pageOf(rows, page.value);
  return listResponse(list.rows, list.hasMore, "customers");
});

export const POST = apiRoute({ allowKey: true }, (request, caller) =>
  withIdempotency(request, caller, async (rawBody) => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(createCustomerSchema, body.data);
    if (!parsed.ok) return parsed.response;
    const data = parsed.data;

    if (!data.firstName && !data.lastName && !data.email && !data.walletAddress) {
      return apiError(
        "validation_failed",
        "At least one of firstName, lastName, email, or walletAddress is required",
      );
    }

    const [inserted] = await db
      .insert(customers)
      .values({
        organizationId: caller.organizationId,
        livemode: caller.livemode,
        customerId: `manual_${randomBytes(6).toString("hex")}`,
        firstName: data.firstName ?? null,
        lastName: data.lastName ?? null,
        email: data.email ?? null,
        walletAddress: data.walletAddress ?? null,
        country: data.country ? data.country.toUpperCase() : null,
        taxId: data.taxId ?? null,
        source: "manual",
        metadata: data.metadata,
      })
      .returning();

    return NextResponse.json({ customer: inserted });
  }),
);
