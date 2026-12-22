import { customers, invoices, payments, products, subscriptions } from "@paylix/db/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { updateCustomerSchema } from "@/lib/api-schemas/customers";
import { db } from "@/lib/db";
import { findCustomer } from "@/lib/find-customer";
import { orgScope } from "@/lib/org-scope";
import { parseWith, readJsonBody } from "../../_shared/http";

const notFound = () => apiError("not_found", "Customer not found", 404);

export const GET = apiRoute<{ id: string }>(
  { allowKey: true },
  async (_request, caller, { id }) => {
    const customer = await findCustomer(caller, id);
    if (!customer) return notFound();

    const [customerPayments, customerSubscriptions, customerInvoices] =
      await Promise.all([
        db
          .select({
            id: payments.id,
            amount: payments.amount,
            fee: payments.fee,
            status: payments.status,
            txHash: payments.txHash,
            createdAt: payments.createdAt,
            productName: products.name,
            productType: products.type,
            metadata: payments.metadata,
            livemode: payments.livemode,
          })
          .from(payments)
          .leftJoin(products, eq(payments.productId, products.id))
          .where(and(eq(payments.customerId, customer.id), orgScope(payments, caller)))
          .orderBy(desc(payments.createdAt)),
        db
          .select({
            id: subscriptions.id,
            status: subscriptions.status,
            createdAt: subscriptions.createdAt,
            nextChargeDate: subscriptions.nextChargeDate,
            trialEndsAt: subscriptions.trialEndsAt,
            productName: products.name,
            metadata: subscriptions.metadata,
            pausedBy: subscriptions.pausedBy,
            livemode: subscriptions.livemode,
          })
          .from(subscriptions)
          .leftJoin(products, eq(subscriptions.productId, products.id))
          .where(
            and(
              eq(subscriptions.customerId, customer.id),
              orgScope(subscriptions, caller),
            ),
          )
          .orderBy(desc(subscriptions.createdAt)),
        db
          .select({
            id: invoices.id,
            number: invoices.number,
            totalCents: invoices.totalCents,
            currency: invoices.currency,
            issuedAt: invoices.issuedAt,
            emailStatus: invoices.emailStatus,
            hostedToken: invoices.hostedToken,
            livemode: invoices.livemode,
          })
          .from(invoices)
          .where(
            and(eq(invoices.customerId, customer.id), orgScope(invoices, caller)),
          )
          .orderBy(desc(invoices.issuedAt)),
      ]);

    return NextResponse.json({
      customer,
      payments: customerPayments,
      subscriptions: customerSubscriptions,
      invoices: customerInvoices,
    });
  },
);

export const PATCH = apiRoute<{ id: string }>(
  { allowKey: true },
  async (request, caller, { id }) => {
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = parseWith(updateCustomerSchema, body.data);
    if (!parsed.ok) return parsed.response;

    const { country, ...updates } = parsed.data;
    const values = {
      ...updates,
      ...(country === undefined ? {} : { country: country?.toUpperCase() || null }),
    };
    if (Object.values(values).every((value) => value === undefined)) {
      return apiError("invalid_request", "No fields to update");
    }

    const customer = await findCustomer(caller, id);
    if (!customer) return notFound();
    const [updated] = await db
      .update(customers)
      .set(values)
      // It may have been deleted or erased since it was read.
      .where(
        and(
          eq(customers.id, customer.id),
          orgScope(customers, caller),
          isNull(customers.deletedAt),
        ),
      )
      .returning();
    if (!updated) return notFound();
    return NextResponse.json({ customer: updated });
  },
);
