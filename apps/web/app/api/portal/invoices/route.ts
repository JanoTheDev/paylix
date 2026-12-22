import { invoices } from "@paylix/db/schema";
import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePortalCustomer } from "@/lib/portal-auth";

export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const portal = await requirePortalCustomer(request, params);
  if (!portal.ok) return portal.response;
  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      totalCents: invoices.totalCents,
      currency: invoices.currency,
      issuedAt: invoices.issuedAt,
      hostedToken: invoices.hostedToken,
    })
    .from(invoices)
    .where(eq(invoices.customerId, portal.customer.id))
    .orderBy(desc(invoices.issuedAt))
    .limit(100);
  return NextResponse.json({ invoices: rows });
}
