import type { Database } from "@paylix/db/client";
import { isPublicCheckout } from "@paylix/db/public-checkout";
import {
  type CheckoutSession,
  checkoutSessions,
  customers,
  invoiceLineItems,
  invoices,
  merchantProfiles,
  type PaymentRequest,
  paymentRequests,
  payments,
  products,
} from "@paylix/db/schema";
import { getToken, type NetworkKey } from "@paylix/config/networks";
import { and, eq, sql } from "drizzle-orm";
import { normalizeEmailOrNull } from "./email-normalize";
import type { ChainEvent } from "./events";
import { buildInvoice } from "./invoices/create";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Customer = typeof customers.$inferSelect;

/**
 * The recorded payment of this event, if there is one. A row without a log
 * index is older than that column and stands for its whole transaction.
 *
 * The same transaction in another block was mined again after a reorganisation,
 * with new log positions. Then only `owner` tells its payments apart.
 * shortcut: two charges of one customer in one transaction count as the same
 * then, store the subscription on the payment if anybody batches charges.
 */
export async function findRecordedPayment(
  tx: Pick<Database, "select">,
  event: Pick<ChainEvent, "networkKey" | "txHash" | "blockNumber">,
  logIndex: number | null,
  owner?: { sessionId: string } | { customerId: string },
) {
  const block = event.blockNumber === null ? null : Number(event.blockNumber);
  const rows = await tx
    .select({
      id: payments.id,
      fee: payments.fee,
      logIndex: payments.logIndex,
      blockNumber: payments.blockNumber,
      customerId: payments.customerId,
      sessionId: checkoutSessions.id,
    })
    .from(payments)
    .leftJoin(checkoutSessions, eq(checkoutSessions.paymentId, payments.id))
    .where(and(eq(payments.chain, event.networkKey), eq(payments.txHash, event.txHash)));
  return rows.find((row) => {
    if (row.logIndex === null) return true;
    if (block === null || row.blockNumber === null || row.blockNumber === block) {
      return row.logIndex === logIndex;
    }
    if (!owner) return false;
    return "sessionId" in owner
      ? row.sessionId === owner.sessionId
      : row.customerId === owner.customerId;
  });
}

/** The tax inside `amountCents`, when a full charge of `fullCents` holds `taxCents`. */
export function taxShare(amountCents: number, fullCents: number, taxCents: number): number {
  if (taxCents <= 0 || fullCents <= 0) return 0;
  return amountCents === fullCents ? taxCents : Math.round((amountCents * taxCents) / fullCents);
}

/**
 * A public checkout may name any customer. Only the wallet that pays shows
 * whether it is them.
 */
export function isTheirSession(
  session: Parameters<typeof isPublicCheckout>[0] | undefined,
  customer: Pick<Customer, "walletAddress">,
  wallet: string,
): boolean {
  if (session && !isPublicCheckout(session)) return true;
  return customer.walletAddress?.toLowerCase() === wallet.toLowerCase();
}

/** Finds the session's customer, fills in what is still empty, or creates them. */
export async function upsertSessionCustomer(
  tx: Tx,
  session: CheckoutSession,
  wallet: string,
  livemode: boolean,
): Promise<Customer> {
  const customerIdentifier = session.customerId || `anon_${wallet}`;
  const find = () =>
    tx
      .select()
      .from(customers)
      .where(
        and(
          eq(customers.organizationId, session.organizationId),
          eq(customers.customerId, customerIdentifier),
          eq(customers.livemode, livemode),
        ),
      );
  let [customer] = await find();
  const isPublic = isPublicCheckout(session);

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
        // Mails to this address will carry the customer's portal link, and the
        // wallet counts as theirs from then on.
        ...(session.customerId && isPublic && { email: null, walletAddress: null }),
        livemode,
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;
    // Another payment of the same customer was a moment faster.
    [customer] = await find();
  }

  if (!isTheirSession(session, customer, wallet)) return customer;
  // The wallet proves who paid, not who typed the address in an open checkout.
  const emailIsTheirs = !!session.customerId && !isPublic;
  const patch: Partial<typeof customers.$inferInsert> = Object.fromEntries(
    Object.entries(details).filter(
      ([key, value]) =>
        value && !customer[key as keyof typeof details] && (key !== "email" || emailIsTheirs),
    ),
  );
  // A deleted customer who pays again is a customer again.
  if (customer.deletedAt) patch.deletedAt = null;
  if (Object.keys(patch).length === 0) return customer;
  const [updated] = await tx
    .update(customers)
    .set(patch)
    .where(eq(customers.id, customer.id))
    .returning();
  return updated;
}

/** The lines of a bill for its invoice. Undefined when one is not in whole cents. */
function billLines(bill: PaymentRequest) {
  const { decimals } = getToken(bill.networkKey as NetworkKey, bill.tokenSymbol);
  const unitsPerCent = 10n ** BigInt(decimals - 2);
  if (bill.lines.some((line) => BigInt(line.unitAmount) % unitsPerCent !== 0n)) return undefined;
  return bill.lines.map(({ description, quantity, unitAmount }) => ({
    description,
    quantity,
    unitAmountCents: Number(BigInt(unitAmount) / unitsPerCent),
  }));
}

/**
 * Writes a confirmed payment and its invoice. Always called inside the
 * transaction that also changes the session or subscription, so a crash cannot
 * leave one without the other.
 */
export async function recordPaymentWithInvoice(
  tx: Tx,
  customer: Customer,
  values: Omit<typeof payments.$inferInsert, "customerId" | "status" | "subtotalCents"> & {
    taxCents: number;
  },
  discountCents = 0,
  session?: CheckoutSession,
) {
  const [payment] = await tx
    .insert(payments)
    .values({
      ...values,
      customerId: customer.id,
      status: "confirmed",
      subtotalCents: values.amount - values.taxCents,
    })
    .returning();

  const [product] = await tx
    .select()
    .from(products)
    .where(eq(products.id, values.productId))
    .limit(1);
  if (!product) throw new Error(`Product ${values.productId} not found`);

  // Counting up in one statement holds the row until this transaction ends, so
  // two payments at once cannot get the same number, and a failed one leaves no
  // gap. Test invoices have a counter of their own.
  const counter = values.livemode ? "invoiceSequence" : "testInvoiceCounter";
  const [profile] = await tx
    .insert(merchantProfiles)
    .values({ organizationId: values.organizationId, [counter]: 1 })
    .onConflictDoUpdate({
      target: merchantProfiles.organizationId,
      set: { [counter]: sql`${merchantProfiles[counter]} + 1` },
    })
    .returning();

  const [bill] = session?.paymentRequestId
    ? await tx.select().from(paymentRequests).where(eq(paymentRequests.id, session.paymentRequestId))
    : [];
  const built = buildInvoice({
    profile,
    product,
    // A bill says itself whom it is for, whoever pays it. The customer stays as it is.
    customer: bill
      ? {
          ...customer,
          ...(bill.recipientName && { firstName: bill.recipientName, lastName: null }),
          email: bill.recipientEmail ?? customer.email,
          country: customer.country ?? session?.buyerCountry ?? null,
        }
      : customer,
    payment,
    discountCents,
    lines: bill && billLines(bill),
    sequence: profile[counter],
  });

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
