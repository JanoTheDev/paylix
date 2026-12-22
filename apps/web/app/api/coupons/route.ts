import { NextResponse } from "next/server";
import { and } from "drizzle-orm";
import { coupons } from "@paylix/db/schema";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { createCouponSchema } from "@/lib/api-schemas/coupons";
import { recordAudit } from "@/lib/audit";
import { canonicalCouponCode } from "@/lib/coupon-math";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { MAX_INT32 } from "@/lib/payment-links";
import { clientIp } from "../_shared/client-ip";
import { parseJsonBody } from "../_shared/http";
import { listResponse, pageOf, readPage } from "../_shared/pagination";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(coupons, caller);
  const page = await readPage(request, coupons, scope);
  if (!page.ok) return page.response;
  const found = await db
    .select()
    .from(coupons)
    .where(and(scope, page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const { rows, hasMore } = pageOf(found, page.value);
  return listResponse(rows, hasMore);
});

export const POST = apiRoute({ allowKey: true }, async (request, caller) =>
  withIdempotency(request, caller, async (rawBody) => {
    const { organizationId, livemode, userId } = caller;
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = createCouponSchema.safeParse(body.data);
    if (!parsed.success) {
      return apiError(
        "validation_failed",
        parsed.error.issues.map((i) => i.message).join("; "),
      );
    }
    // The columns are 32-bit integers.
    if (Math.max(parsed.data.amountOffCents ?? 0, parsed.data.maxRedemptions ?? 0) > MAX_INT32) {
      return apiError("validation_failed", "amountOffCents or maxRedemptions is too large");
    }

    const code = canonicalCouponCode(parsed.data.code);
    const [row] = await db
      .insert(coupons)
      .values({
        organizationId,
        livemode,
        code,
        type: parsed.data.type,
        percentOff: parsed.data.type === "percent" ? (parsed.data.percentOff ?? null) : null,
        amountOffCents: parsed.data.type === "fixed" ? (parsed.data.amountOffCents ?? null) : null,
        duration: parsed.data.duration,
        durationInCycles:
          parsed.data.duration === "repeating" ? (parsed.data.durationInCycles ?? null) : null,
        maxRedemptions: parsed.data.maxRedemptions ?? null,
        redeemBy: parsed.data.redeemBy ? new Date(parsed.data.redeemBy) : null,
        firstTimeCustomerOnly: parsed.data.firstTimeCustomerOnly ?? false,
      })
      .onConflictDoNothing()
      .returning();
    // The unique index decides, so two requests at once cannot both win.
    if (!row) {
      return apiError("code_taken", "A coupon with this code already exists", 409);
    }

    void recordAudit({
      organizationId,
      userId,
      apiKeyId: caller.apiKeyId,
      action: "coupon.created",
      resourceType: "coupon",
      resourceId: row.id,
      details: { code, type: row.type },
      ipAddress: clientIp(request),
      livemode,
    });
    return NextResponse.json(row, { status: 201 });
  }),
);
