import { productPrices, products } from "@paylix/db/schema";
import { and, eq, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { createProductSchema } from "@/lib/api-schemas/products";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { clientIp } from "../_shared/client-ip";
import { parseJsonBody, parseWith } from "../_shared/http";
import { listResponse, pageOf, readPage } from "../_shared/pagination";
import { checkInterval, checkPrices, checkProduct, hasTrial, withPrices } from "./checks";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = and(orgScope(products, caller), eq(products.isInternal, false)) as SQL;
  // Oldest first and up to 200, as this list has always been.
  const page = await readPage(request, products, scope, { oldestFirst: true, max: 200 });
  if (!page.ok) return page.response;
  const offset = new URL(request.url).searchParams.get("offset") ?? "0";
  if (!/^\d{1,9}$/.test(offset)) {
    return apiError("validation_failed", "offset must be a whole number");
  }

  const rows = await db
    .select()
    .from(products)
    .where(and(scope, page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1)
    .offset(Number(offset));
  const list = pageOf(rows, page.value);
  return listResponse(await withPrices(list.rows, caller.livemode), list.hasMore);
});

export const POST = apiRoute({ allowKey: true }, (request, caller) =>
  withIdempotency(request, caller, async (rawBody) => {
    const { organizationId, livemode } = caller;
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(createProductSchema, body.data);
    if (!parsed.ok) return parsed.response;
    const data = parsed.data;

    const refused =
      checkProduct(data) ??
      checkInterval(data.billingInterval, livemode) ??
      checkPrices(data.prices, data, livemode);
    if (refused) return refused;

    const isSubscription = data.type === "subscription";
    const created = await db.transaction(async (tx) => {
      const [product] = await tx
        .insert(products)
        .values({
          organizationId,
          livemode,
          name: data.name,
          description: data.description ?? null,
          type: data.type,
          billingInterval: isSubscription ? data.billingInterval : null,
          metadata: data.metadata ?? {},
          // A trial is given once per email address, so it has to be asked for.
          checkoutFields: {
            ...data.checkoutFields,
            ...(hasTrial(data) ? { email: true } : {}),
          },
          taxRateBps: data.taxRateBps ?? null,
          taxLabel: data.taxLabel ?? null,
          reverseChargeEligible: data.reverseChargeEligible ?? false,
          trialDays: isSubscription ? (data.trialDays ?? null) : null,
          trialMinutes: isSubscription ? (data.trialMinutes ?? null) : null,
          allowQuantity: data.allowQuantity,
          minQuantity: data.minQuantity,
          maxQuantity: data.maxQuantity,
        })
        .returning();

      await tx.insert(productPrices).values(
        data.prices.map((price) => ({
          productId: product.id,
          livemode,
          networkKey: price.networkKey,
          tokenSymbol: price.tokenSymbol,
          amount: BigInt(price.amount),
          isActive: true,
        })),
      );
      return product;
    });

    void recordAudit({
      organizationId,
      livemode,
      userId: caller.userId,
      apiKeyId: caller.apiKeyId,
      action: "product.created",
      resourceType: "product",
      resourceId: created.id,
      details: { name: created.name, type: created.type },
      ipAddress: clientIp(request),
    });
    return NextResponse.json(created, { status: 201 });
  }),
);
