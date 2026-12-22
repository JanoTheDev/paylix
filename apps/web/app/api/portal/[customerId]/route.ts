import { db } from "@/lib/db";
import {
  subscriptions,
  payments,
  products,
} from "@paylix/db/schema";
import { eq, desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { requirePortalCustomer } from "@/lib/portal-auth";

/** What the portal page shows, as JSON. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ customerId: string }> },
) {
  const { customerId } = await params;
  const token = new URL(request.url).searchParams.get("token");
  const portal = await requirePortalCustomer(request, { customerId, token });
  if (!portal.ok) return portal.response;
  const { id, customerId: ownId, email, firstName, lastName } = portal.customer;
  const customer = { id, customerId: ownId, email, firstName, lastName };

  const subs = await db
    .select({
      id: subscriptions.id,
      status: subscriptions.status,
      nextChargeDate: subscriptions.nextChargeDate,
      onChainId: subscriptions.onChainId,
      createdAt: subscriptions.createdAt,
      productName: products.name,
      tokenSymbol: subscriptions.tokenSymbol,
      billingInterval: products.billingInterval,
      trialEndsAt: subscriptions.trialEndsAt,
      trialConversionLastError: subscriptions.trialConversionLastError,
      productId: subscriptions.productId,
    })
    .from(subscriptions)
    .innerJoin(products, eq(subscriptions.productId, products.id))
    .where(eq(subscriptions.customerId, customer.id))
    .orderBy(desc(subscriptions.createdAt));

  const pays = await db
    .select({
      id: payments.id,
      amount: payments.amount,
      status: payments.status,
      txHash: payments.txHash,
      token: payments.token,
      createdAt: payments.createdAt,
      productName: products.name,
    })
    .from(payments)
    .innerJoin(products, eq(payments.productId, products.id))
    .where(eq(payments.customerId, customer.id))
    .orderBy(desc(payments.createdAt))
    .limit(50);

  return NextResponse.json({
    customer,
    subscriptions: subs,
    payments: pays,
  });
}
