import { db } from "@/lib/db";
import { NextResponse } from "next/server";
import { checkoutSessions, productPrices, products } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiError } from "@/lib/api-error";
import { recordAudit } from "@/lib/audit";
import { checkoutUrl, createCheckoutSession } from "@/lib/checkout-sessions";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { isServedNetwork } from "@/lib/deployment";
import { clientIp } from "../_shared/client-ip";
import { parseWith, readJsonBody } from "../_shared/http";
import { listResponse, pageOf, readPage } from "../_shared/pagination";
import { hasExpired } from "../checkout/[id]/edit-session";

const LINK_TTL_MS = 24 * 60 * 60 * 1000;

const createCheckoutLinkSchema = z.object({
  productId: z.string().uuid(),
  customerId: z.string().optional(),
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
});

export async function GET(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, livemode } = ctx;

  const scope = orgScope(checkoutSessions, { organizationId, livemode });
  const page = await readPage(request, checkoutSessions, scope);
  if (!page.ok) return page.response;
  const found = await db
    .select({
      id: checkoutSessions.id,
      clientSecret: checkoutSessions.clientSecret,
      relayTxHash: checkoutSessions.relayTxHash,
      relayInFlightAt: checkoutSessions.relayInFlightAt,
      productId: checkoutSessions.productId,
      productName: products.name,
      customerId: checkoutSessions.customerId,
      merchantWallet: checkoutSessions.merchantWallet,
      amount: checkoutSessions.amount,
      networkKey: checkoutSessions.networkKey,
      tokenSymbol: checkoutSessions.tokenSymbol,
      type: checkoutSessions.type,
      status: checkoutSessions.status,
      successUrl: checkoutSessions.successUrl,
      cancelUrl: checkoutSessions.cancelUrl,
      metadata: checkoutSessions.metadata,
      paymentId: checkoutSessions.paymentId,
      subscriptionId: checkoutSessions.subscriptionId,
      viewedAt: checkoutSessions.viewedAt,
      completedAt: checkoutSessions.completedAt,
      expiresAt: checkoutSessions.expiresAt,
      createdAt: checkoutSessions.createdAt,
      livemode: checkoutSessions.livemode,
    })
    .from(checkoutSessions)
    .leftJoin(products, eq(checkoutSessions.productId, products.id))
    .where(and(scope, page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const { rows, hasMore } = pageOf(found, page.value);

  return listResponse(
    rows.map(({ clientSecret, relayTxHash, relayInFlightAt, ...row }) => ({
      ...row,
      amount: row.amount.toString(),
      status: hasExpired({ ...row, relayTxHash, relayInFlightAt })
        ? "expired"
        : row.status,
      url: checkoutUrl({ id: row.id, clientSecret }),
    })),
    hasMore,
  );
}

export async function POST(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, userId, livemode } = ctx;

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(createCheckoutLinkSchema, body.data);
  if (!parsed.ok) return parsed.response;

  const offered = (
    await db
      .select({ networkKey: productPrices.networkKey })
      .from(productPrices)
      .where(
        and(
          eq(productPrices.productId, parsed.data.productId),
          eq(productPrices.livemode, livemode),
          eq(productPrices.isActive, true),
        ),
      )
  ).filter((price) => isServedNetwork(price.networkKey, livemode)).length;
  const created = await createCheckoutSession({
    ...parsed.data,
    organizationId,
    livemode,
    // With several prices the buyer picks: a fixed one cannot be changed later.
    currency: offered > 1 ? null : "first",
    ttlMs: LINK_TTL_MS,
  });
  if (!created.ok) return apiError(created.code, created.message, created.status);
  const { session, url } = created;

  void recordAudit({
    organizationId,
    userId,
    action: "checkout_link.created",
    resourceType: "checkout_session",
    resourceId: session.id,
    details: { productId: session.productId },
    ipAddress: clientIp(request),
    livemode,
  });

  return NextResponse.json(
    { id: session.id, url, status: session.status, expiresAt: session.expiresAt },
    { status: 201 },
  );
}
