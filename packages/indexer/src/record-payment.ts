import type { Database } from "@paylix/db/client";
import {
  type CheckoutSession,
  customers,
  invoiceLineItems,
  invoices,
  merchantProfiles,
  payments,
  products,
} from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { normalizeEmailOrNull } from "./email-normalize";
import { buildInvoice } from "./invoices/create";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Customer = typeof customers.$inferSelect;

/** Finds the session's customer, fills in what is still empty, or creates them. */
export async function upsertSessionCustomer(
  tx: Tx,
  session: CheckoutSession,
  wallet: string,
  livemode: boolean,
): Promise<Customer> {
  const customerIdentifier = session.customerId || `anon_${wallet}`;
  const [customer] = await tx
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.organizationId, session.organizationId),
        eq(customers.customerId, customerIdentifier),
        eq(customers.livemode, livemode),
      ),
    );

  const details = {
    walletAddress: wallet,
    country: session.buyerCountry,
    taxId: session.buyerTaxId,
    firstName: session.buyerFirstName,
    lastName: session.buyerLastName,
    email: normalizeEmailOrNull(session.buyerEmail),
    phone: session.buyerPhone,
  };

  if (!customer) {
    const [created] = await tx
      .insert(customers)
      .values({
        organizationId: session.organizationId,
        customerId: customerIdentifier,
        ...details,
        livemode,
      })
      .returning();
    return created;
  }

  const patch = Object.fromEntries(
    Object.entries(details).filter(
      ([key, value]) => value && !customer[key as keyof typeof details],
    ),
  );
  if (Object.keys(patch).length === 0) return customer;
  const [updated] = await tx
    .update(customers)
    .set(patch)
    .where(eq(customers.id, customer.id))
    .returning();
  return updated;
}

/**
 * Writes a confirmed payment and its invoice. Always called inside the
 * transaction that also changes the session or subscription, so a crash cannot
 * leave one without the other.
 */
export async function recordPaymentWithInvoice(
  tx: Tx,
  customer: Customer,
  values: Omit<typeof payments.$inferInsert, "customerId" | "status">,
) {
  const [payment] = await tx
    .insert(payments)
    .values({ ...values, customerId: customer.id, status: "confirmed" })
    .returning();

  const [product] = await tx
    .select()
    .from(products)
    .where(eq(products.id, values.productId))
    .limit(1);
  if (!product) throw new Error(`Product ${values.productId} not found`);

  // A blank profile, so there is always a row to count invoices on.
  await tx
    .insert(merchantProfiles)
    .values({ organizationId: values.organizationId })
    .onConflictDoNothing({ target: merchantProfiles.organizationId });
  const [profile] = await tx
    .select()
    .from(merchantProfiles)
    .where(eq(merchantProfiles.organizationId, values.organizationId))
    .limit(1);
  if (!profile) throw new Error("merchant_profiles row missing after upsert");

  const built = buildInvoice({ profile, product, customer, payment });

  await tx
    .update(merchantProfiles)
    .set({ invoiceSequence: built.nextSequence })
    .where(eq(merchantProfiles.organizationId, values.organizationId));

  // Without a filled-in profile the invoice still exists, so numbers stay
  // sequential, but it is not mailed.
  const emailable =
    profile.legalName.trim().length > 0 && profile.supportEmail.trim().length > 0;

  const [invoice] = await tx
    .insert(invoices)
    .values({
      ...built.invoice,
      emailStatus: emailable ? "pending" : "skipped",
      livemode: values.livemode,
    })
    .returning();

  await tx.insert(invoiceLineItems).values(
    built.lineItems.map((item) => ({
      ...item,
      invoiceId: invoice.id,
      livemode: values.livemode,
    })),
  );

  return { payment, invoice, emailable };
}
