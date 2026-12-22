import { products, subscriptions } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { giftSubscriptionSchema } from "@/lib/api-schemas/subscriptions";
import { recordAudit } from "@/lib/audit";
import { intervalToSeconds } from "@/lib/billing-intervals";
import { BLOCKLIST_MESSAGE, findBlocklistMatch } from "@/lib/blocklist";
import { loadOrgBlocklist } from "@/lib/blocklist-load";
import { db } from "@/lib/db";
import { findCustomer } from "@/lib/find-customer";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { emitSubscriptionEvent } from "@/lib/subscription-events";
import { clientIp } from "../../_shared/client-ip";
import { parseJsonBody, parseWith } from "../../_shared/http";

/** Gives a subscription without a payment. Nothing of it is on the chain. */
export const POST = apiRoute(
  { allowKey: true, roles: PRIVILEGED_ROLES },
  (request, caller) =>
    withIdempotency(request, caller, async (rawBody) => {
      const body = parseJsonBody(rawBody);
      if (!body.ok) return body.response;
      const parsed = parseWith(giftSubscriptionSchema, body.data);
      if (!parsed.ok) return parsed.response;
      const { productId, metadata = {} } = parsed.data;
      const expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null;
      if (expiresAt && expiresAt.getTime() <= Date.now()) {
        return apiError("validation_failed", "expiresAt must be in the future");
      }

      const [[product], customer, blocklist] = await Promise.all([
        db
          .select()
          .from(products)
          .where(and(eq(products.id, productId), orgScope(products, caller))),
        findCustomer(caller, parsed.data.customerId),
        loadOrgBlocklist(caller.organizationId, caller.livemode),
      ]);
      if (!product) return apiError("not_found", "Product not found", 404);
      if (product.type !== "subscription") {
        return apiError("invalid_product", "Gift requires a subscription product", 409);
      }
      if (!customer) return apiError("not_found", "Customer not found", 404);
      const blocked = findBlocklistMatch({
        wallet: customer.walletAddress,
        email: customer.email,
        country: customer.country,
        entries: blocklist,
      });
      if (blocked) return apiError("blocked", BLOCKLIST_MESSAGE, 403);

      const gift = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(subscriptions)
          .values({
            productId: product.id,
            organizationId: caller.organizationId,
            livemode: caller.livemode,
            customerId: customer.id,
            subscriberAddress: "",
            contractAddress: "",
            networkKey: "",
            tokenSymbol: "",
            status: "active",
            intervalSeconds: intervalToSeconds(product.billingInterval),
            nextChargeDate: expiresAt,
            currentPeriodStart: new Date(),
            currentPeriodEnd: expiresAt,
            metadata,
            isGift: true,
            giftExpiresAt: expiresAt,
          })
          .returning();
        await emitSubscriptionEvent(tx, row, "subscription.created", {
          checkoutId: null,
          amount: 0,
          currency: null,
          chain: null,
          interval: row.intervalSeconds,
          subscriberAddress: null,
          merchantAddress: null,
          txHash: null,
          gift: true,
          expiresAt: expiresAt?.toISOString() ?? null,
        });
        return row;
      });

      void recordAudit({
        organizationId: caller.organizationId,
        livemode: caller.livemode,
        userId: caller.userId,
        apiKeyId: caller.apiKeyId,
        action: "subscription.gifted",
        resourceType: "subscription",
        resourceId: gift.id,
        details: {
          productId: product.id,
          customerId: customer.customerId,
          expiresAt: expiresAt?.toISOString() ?? null,
        },
        ipAddress: clientIp(request),
      });
      return NextResponse.json(
        {
          id: gift.id,
          productId: gift.productId,
          customerId: gift.customerId,
          status: gift.status,
          intervalSeconds: gift.intervalSeconds,
          nextChargeDate: gift.nextChargeDate,
          currentPeriodStart: gift.currentPeriodStart,
          currentPeriodEnd: gift.currentPeriodEnd,
          metadata: gift.metadata,
          isGift: gift.isGift,
          giftExpiresAt: gift.giftExpiresAt,
          livemode: gift.livemode,
          createdAt: gift.createdAt,
        },
        { status: 201 },
      );
    }),
);
