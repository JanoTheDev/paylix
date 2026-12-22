import { paymentLinks } from "@paylix/db/schema";
import { and, getTableColumns } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { createPaymentLinkSchema } from "@/lib/api-schemas/payment-links";
import { recordAudit } from "@/lib/audit";
import { checkCustomerId, checkLinkTarget } from "@/lib/checkout-sessions";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { MAX_INT32, paidThroughLink, paymentLinkUrl } from "@/lib/payment-links";
import { clientIp } from "../_shared/client-ip";
import { parseJsonBody } from "../_shared/http";
import { listResponse, pageOf, readPage } from "../_shared/pagination";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(paymentLinks, caller);
  const page = await readPage(request, paymentLinks, scope);
  if (!page.ok) return page.response;
  const found = await db
    .select({ ...getTableColumns(paymentLinks), redemptionCount: paidThroughLink })
    .from(paymentLinks)
    .where(and(scope, page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const { rows, hasMore } = pageOf(found, page.value);
  return listResponse(
    rows.map((row) => ({ ...row, url: paymentLinkUrl(row.id) })),
    hasMore,
  );
});

export const POST = apiRoute({ allowKey: true }, async (request, caller) =>
  withIdempotency(request, caller, async (rawBody) => {
    const { organizationId, livemode, userId } = caller;
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = createPaymentLinkSchema.safeParse(body.data);
    if (!parsed.success) {
      return apiError(
        "validation_failed",
        parsed.error.issues.map((i) => i.message).join("; "),
      );
    }
    const { networkKey, tokenSymbol, ...data } = parsed.data;
    if ((data.maxRedemptions ?? 0) > MAX_INT32) {
      return apiError("validation_failed", "maxRedemptions is too large");
    }
    if (!networkKey !== !tokenSymbol) {
      return apiError(
        "invalid_request",
        "networkKey and tokenSymbol must both be provided or both omitted",
      );
    }

    const badCustomer = checkCustomerId(data.customerId);
    if (badCustomer) {
      return apiError(badCustomer.code, badCustomer.message, badCustomer.status);
    }

    // A link nobody can pay must fail here, not in front of a buyer.
    const target = await checkLinkTarget({
      organizationId,
      livemode,
      productId: data.productId,
      currency: networkKey && tokenSymbol ? { networkKey, tokenSymbol } : null,
    });
    if (!target.ok) return apiError(target.code, target.message, target.status);

    const [row] = await db
      .insert(paymentLinks)
      .values({
        organizationId,
        livemode,
        productId: data.productId,
        name: data.name,
        customerId: data.customerId || null,
        networkKey: networkKey ?? null,
        tokenSymbol: tokenSymbol ?? null,
        maxRedemptions: data.maxRedemptions ?? null,
        metadata: data.metadata ?? {},
      })
      .returning();

    void recordAudit({
      organizationId,
      userId,
      apiKeyId: caller.apiKeyId,
      action: "payment_link.created",
      resourceType: "payment_link",
      resourceId: row.id,
      details: { productId: row.productId, name: row.name },
      ipAddress: clientIp(request),
      livemode,
    });
    return NextResponse.json({ ...row, url: paymentLinkUrl(row.id) }, { status: 201 });
  }),
);
