import { randomUUID } from "node:crypto";
import { hasConfirmedOwner } from "@paylix/db/confirmed-owner";
import {
  hashPaymentRequestToken,
  paymentRequestPath,
  paymentRequestToken,
} from "@paylix/db/payment-request-link";
import {
  checkoutSessions,
  customers,
  emailOutbox,
  merchantProfiles,
  type PaymentRequest,
  type PaymentRequestLine,
  paymentRequests,
  productPrices,
  products,
} from "@paylix/db/schema";
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { z } from "zod/v4";
import { baseUnitsPerCentFor } from "@/app/api/_shared/token-scale";
import {
  isOpen,
  isRelayInFlight,
  OPEN_STATUSES,
  type Tx,
} from "@/app/api/checkout/[id]/edit-session";
import { appUrl, mailIsSetUp } from "./account-mail";
import type {
  createPaymentRequestSchema,
  updatePaymentRequestSchema,
} from "./api-schemas/payment-requests";
import {
  type CheckoutFailure,
  checkoutPath,
  createCheckoutSession,
  failure,
  priceFor,
  quoteCurrency,
} from "./checkout-sessions";
import { db } from "./db";
import { findCustomer } from "./find-customer";
import { type Ctx, orgScope } from "./org-scope";
import { MAX_INT32 } from "./payment-links";
import { readSecret } from "./server-env";
import type { SessionPrice } from "./session-price";

/**
 * A bill is paid through the normal checkout, so it needs a product. It gets a
 * hidden one of its own with the same id: `products.id = payment_requests.id`.
 */

const SESSION_TTL_MS = 30 * 60 * 1000;

const linkSecret = () => readSecret("BETTER_AUTH_SECRET");

/** The link for the customer, or null when it cannot be made any more. */
export function paymentRequestUrl(bill: Pick<PaymentRequest, "id" | "tokenHash">): string | null {
  const path = paymentRequestPath(bill, linkSecret());
  return path && appUrl(path);
}

/** The bill as the API shows it. `customerId` is the merchant's own id. */
export function describeRequest(bill: PaymentRequest, customerId: string | null) {
  return {
    id: bill.id,
    status: bill.status,
    customerId,
    recipientName: bill.recipientName,
    recipientEmail: bill.recipientEmail,
    lines: bill.lines,
    subtotalAmount: bill.subtotalAmount.toString(),
    taxAmount: bill.taxAmount?.toString() ?? null,
    taxRateBps: bill.taxRateBps,
    taxLabel: bill.taxLabel,
    amount: bill.amount.toString(),
    networkKey: bill.networkKey,
    tokenSymbol: bill.tokenSymbol,
    note: bill.note,
    dueAt: bill.dueAt,
    remindersEnabled: bill.remindersEnabled,
    paymentId: bill.paymentId,
    livemode: bill.livemode,
    sentAt: bill.sentAt,
    paidAt: bill.paidAt,
    voidedAt: bill.voidedAt,
    createdAt: bill.createdAt,
  };
}

export async function findRequest(scope: Ctx, id: string) {
  const [row] = await db
    .select({ bill: paymentRequests, customerId: customers.customerId })
    .from(paymentRequests)
    .leftJoin(customers, eq(customers.id, paymentRequests.customerId))
    .where(and(eq(paymentRequests.id, id), orgScope(paymentRequests, scope)));
  return row ?? null;
}

type Terms = Pick<PaymentRequest, "lines" | "taxRateBps" | "taxLabel"> & {
  networkKey: string;
  tokenSymbol: string;
};

/** The same sum the checkout will ask for, because the same rule works it out. */
async function priceOf(
  organizationId: string,
  terms: Terms,
): Promise<{ ok: true; price: SessionPrice } | CheckoutFailure> {
  const { lines, networkKey, tokenSymbol, taxRateBps, taxLabel } = terms;
  const subtotal = lines.reduce(
    (sum, line) => sum + BigInt(line.unitAmount) * BigInt(line.quantity),
    0n,
  );
  const unitsPerCent = baseUnitsPerCentFor(networkKey, tokenSymbol);
  if (unitsPerCent === null) {
    return failure("validation_failed", `Unknown token "${tokenSymbol}" on "${networkKey}"`);
  }
  if (subtotal < unitsPerCent) {
    return failure("validation_failed", "A bill must be for at least one cent");
  }
  const priced = await priceFor({
    product: { organizationId, taxRateBps, taxLabel, reverseChargeEligible: false },
    networkKey,
    tokenSymbol,
    subtotal,
    coupon: null,
    buyer: { country: null, taxId: null },
  });
  // Payments and invoices are kept in cents, in a 32-bit column.
  if (priced.ok && priced.price.amount / unitsPerCent > BigInt(MAX_INT32)) {
    return failure("validation_failed", "The bill is too large to be recorded");
  }
  return priced;
}

/** What the checkout, the receipt and the payment list call this bill. */
function productText(lines: PaymentRequestLine[]): { name: string; description: string | null } {
  const [first, ...rest] = lines;
  const plain = rest.length === 0 && first.quantity === 1;
  return {
    name: rest.length > 0 ? `${first.description} and ${rest.length} more` : first.description,
    description: plain
      ? null
      : lines.map((line) => `${line.quantity} × ${line.description}`).join(", "),
  };
}

/** Postgres does not keep the order of the fields, so they are compared one by one. */
const sameLines = (a: PaymentRequestLine[], b: PaymentRequestLine[]) =>
  a.length === b.length &&
  a.every(
    (line, i) =>
      line.description === b[i].description &&
      line.quantity === b[i].quantity &&
      BigInt(line.unitAmount) === BigInt(b[i].unitAmount),
  );

/** A bill has one name, a customer two. Put together again they are what the merchant wrote. */
function contactOf(bill: Pick<PaymentRequest, "recipientName" | "recipientEmail">) {
  const [firstName, ...rest] = (bill.recipientName ?? "").split(" ");
  return {
    firstName: firstName || null,
    lastName: rest.join(" ") || null,
    email: bill.recipientEmail,
  };
}

const requestMoney = ({ subtotalAmount, taxAmount, amount }: SessionPrice) => ({
  subtotalAmount,
  taxAmount,
  amount,
});

export const MAIL_OFF =
  "This bill cannot be mailed: these mails are off in your settings or on this server, or no owner of the team has confirmed their address. Send the link yourself.";

export type RequestResult =
  | { ok: true; bill: PaymentRequest; customerId: string | null }
  | CheckoutFailure;

export async function createPaymentRequest(
  scope: Ctx & { userId: string | null },
  input: z.infer<typeof createPaymentRequestSchema>,
): Promise<RequestResult> {
  const { organizationId, livemode } = scope;
  const customer = input.customerId ? await findCustomer(scope, input.customerId) : null;
  if (input.customerId && !customer) {
    return failure("not_found", "There is no customer with this id. Create it first.", 404);
  }
  const recipientEmail = input.recipientEmail ?? customer?.email ?? null;
  if (input.sendEmail && !recipientEmail) {
    return failure("validation_failed", "sendEmail needs a recipientEmail: the customer has none");
  }
  if (input.sendEmail && !(await canMailRequests(organizationId))) {
    return failure("invalid_state", MAIL_OFF, 409);
  }

  const { networkKey, tokenSymbol, lines } = input;
  // Zero is no tax, and a bill without tax shows none.
  const taxRateBps = input.taxRateBps || null;
  const taxLabel = (taxRateBps && input.taxLabel) || null;
  const priced = await priceOf(organizationId, {
    lines,
    networkKey,
    tokenSymbol,
    taxRateBps,
    taxLabel,
  });
  if (!priced.ok) return priced;

  const id = randomUUID();
  const product = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(products)
      .values({
        id,
        organizationId,
        livemode,
        ...productText(lines),
        type: "one_time",
        taxRateBps,
        taxLabel,
        isInternal: true,
      })
      .returning();
    await tx.insert(productPrices).values({
      productId: id,
      livemode,
      networkKey,
      tokenSymbol,
      amount: priced.price.subtotalAmount,
    });
    return row;
  });
  // A bill nobody can pay must fail here, not in front of the customer.
  let made = false;
  try {
    const quoted = await quoteCurrency(product, { networkKey, tokenSymbol });
    if (!quoted.ok) return quoted;
    const bill = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(paymentRequests)
        .values({
          id,
          organizationId,
          livemode,
          tokenHash: hashPaymentRequestToken(paymentRequestToken(id, linkSecret())),
          customerId: customer?.id ?? null,
          recipientName:
            input.recipientName ||
            [customer?.firstName, customer?.lastName].filter(Boolean).join(" ") ||
            null,
          recipientEmail,
          lines,
          ...requestMoney(priced.price),
          taxRateBps,
          taxLabel: priced.price.taxLabel,
          networkKey,
          tokenSymbol,
          note: input.note?.trim() || null,
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          remindersEnabled: input.remindersEnabled ?? true,
          createdBy: scope.userId,
        })
        .returning();
      if (input.sendEmail) await queueRequestMail(tx, row);
      return row;
    });
    made = true;
    return { ok: true, bill, customerId: customer?.customerId ?? null };
  } finally {
    if (!made) await db.delete(products).where(eq(products.id, id));
  }
}

/** The indexer sends it, and looks up the address only then. */
export async function queueRequestMail(
  tx: Pick<Tx, "insert">,
  bill: Pick<PaymentRequest, "id" | "organizationId">,
): Promise<void> {
  await tx.insert(emailOutbox).values({
    kind: "payment-request",
    dedupeKey: `payment-request:${bill.id}:${Date.now()}`,
    organizationId: bill.organizationId,
    data: { requestId: bill.id },
  });
}

/** Can this server mail bills, may the team, and does it want that? */
export async function canMailRequests(organizationId: string): Promise<boolean> {
  if (!mailIsSetUp() || !(await hasConfirmedOwner(db, organizationId))) return false;
  const [profile] = await db
    .select({
      enabled: merchantProfiles.notificationsEnabled,
      preferences: merchantProfiles.notificationPreferences,
    })
    .from(merchantProfiles)
    .where(eq(merchantProfiles.organizationId, organizationId));
  return !profile || (profile.enabled && profile.preferences?.paymentRequest !== false);
}

/**
 * Changes an open bill. Its checkouts are locked first and then the bill, in
 * the order a payment takes them, so nobody pays a bill while it changes.
 */
async function changeOpenRequest(
  scope: Ctx,
  id: string,
  change: (
    bill: PaymentRequest,
    tx: Tx,
  ) => Promise<
    | { ok: true; patch: Partial<typeof paymentRequests.$inferInsert>; endCheckouts: boolean }
    | CheckoutFailure
  >,
): Promise<RequestResult> {
  const found = await findRequest(scope, id);
  if (!found) return failure("not_found", "Payment request not found", 404);
  return db.transaction(async (tx) => {
    const attempts = eq(checkoutSessions.paymentRequestId, id);
    const sessions = await tx
      .select()
      .from(checkoutSessions)
      .where(attempts)
      .orderBy(checkoutSessions.id)
      .for("update");
    const [bill] = await tx
      .select()
      .from(paymentRequests)
      .where(eq(paymentRequests.id, id))
      .for("update");
    if (bill?.status !== "open") {
      return failure("invalid_state", `This payment request is ${bill?.status ?? "gone"}.`, 409);
    }
    const paying = sessions.some(
      (s) => s.status === "relaying" || (isOpen(s.status) && isRelayInFlight(s)),
    );
    if (paying) {
      return failure("invalid_state", "This payment request is being paid right now.", 409);
    }

    const changed = await change(bill, tx);
    if (!changed.ok) return changed;
    const [updated] = await tx
      .update(paymentRequests)
      .set({ ...changed.patch, updatedAt: new Date() })
      .where(eq(paymentRequests.id, id))
      .returning();
    // Whom the receipt goes to. A restarted checkout can be a stranger's.
    await tx
      .update(checkoutSessions)
      .set({
        buyerEmail: updated.recipientEmail,
        buyerFirstName: contactOf(updated).firstName,
        buyerLastName: contactOf(updated).lastName,
      })
      .where(
        and(
          attempts,
          inArray(checkoutSessions.status, [...OPEN_STATUSES]),
          isNull(checkoutSessions.restartedFrom),
        ),
      );
    if (changed.endCheckouts) {
      // Only out of time: the indexer closes them and sends checkout.expired.
      const now = new Date();
      await tx
        .update(checkoutSessions)
        .set({ expiresAt: now })
        .where(
          and(
            attempts,
            inArray(checkoutSessions.status, [...OPEN_STATUSES]),
            gt(checkoutSessions.expiresAt, now),
          ),
        );
    }
    return { ok: true, bill: updated, customerId: found.customerId };
  });
}

/** Withdraws an open bill. Doing it twice is no error. */
export async function voidPaymentRequest(scope: Ctx, id: string): Promise<RequestResult> {
  const done = await changeOpenRequest(scope, id, async () => ({
    ok: true,
    patch: { status: "void", voidedAt: new Date() },
    endCheckouts: true,
  }));
  if (done.ok || done.code !== "invalid_state") return done;
  const now = await findRequest(scope, id);
  return now?.bill.status === "void" ? { ok: true, ...now } : done;
}

export async function updatePaymentRequest(
  scope: Ctx,
  id: string,
  input: z.infer<typeof updatePaymentRequestSchema>,
): Promise<RequestResult> {
  return changeOpenRequest(scope, id, async (bill, tx) => {
    const { dueAt, note, lines, recipientName, recipientEmail, remindersEnabled } = input;
    const patch: Partial<typeof paymentRequests.$inferInsert> = {
      remindersEnabled,
      recipientName: recipientName === "" ? null : recipientName,
      recipientEmail,
      note: note === undefined ? undefined : note?.trim() || null,
    };
    if (recipientEmail === null && !bill.customerId) {
      return failure("validation_failed", "A mail address is needed when no customer is named");
    }
    const due = dueAt === undefined ? bill.dueAt : dueAt === null ? null : new Date(dueAt);
    if (due?.getTime() !== bill.dueAt?.getTime()) {
      Object.assign(patch, { dueAt: due, dueReminderSentAt: null, overdueReminderSentAt: null });
    }
    let newPrice = false;
    if (lines !== undefined || input.taxRateBps !== undefined || input.taxLabel !== undefined) {
      const taxRateBps =
        (input.taxRateBps === undefined ? bill.taxRateBps : input.taxRateBps) || null;
      const terms = {
        networkKey: bill.networkKey,
        tokenSymbol: bill.tokenSymbol,
        lines: lines ?? bill.lines,
        taxRateBps,
        taxLabel:
          (taxRateBps && (input.taxLabel === undefined ? bill.taxLabel : input.taxLabel)) || null,
      };
      const priced = await priceOf(bill.organizationId, terms);
      if (!priced.ok) return priced;
      // The form sends all it has. What is the same must not end a checkout.
      newPrice =
        taxRateBps !== bill.taxRateBps ||
        priced.price.taxLabel !== bill.taxLabel ||
        !sameLines(terms.lines, bill.lines);
      if (!newPrice) return { ok: true, patch, endCheckouts: false };
      await tx
        .update(products)
        .set({ ...productText(terms.lines), taxRateBps, taxLabel: terms.taxLabel })
        .where(eq(products.id, id));
      await tx
        .update(productPrices)
        .set({ amount: priced.price.subtotalAmount })
        .where(eq(productPrices.productId, id));
      Object.assign(patch, {
        lines: terms.lines,
        taxRateBps,
        ...requestMoney(priced.price),
        taxLabel: priced.price.taxLabel,
      });
    }
    return { ok: true, patch, endCheckouts: newPrice };
  });
}

/** What the public page shows. The token is the only proof the reader has. */
export async function findRequestByToken(token: string) {
  if (!/^[\w-]{43}$/.test(token)) return null;
  const [bill] = await db
    .select()
    .from(paymentRequests)
    .where(eq(paymentRequests.tokenHash, hashPaymentRequestToken(token)));
  return bill ?? null;
}

/** Was a payment for this bill sent that the chain has not confirmed yet? */
export async function isBeingPaid(id: string): Promise<boolean> {
  const [session] = await db
    .select({ id: checkoutSessions.id })
    .from(checkoutSessions)
    .where(and(eq(checkoutSessions.paymentRequestId, id), eq(checkoutSessions.status, "relaying")))
    .limit(1);
  return !!session;
}

/**
 * The checkout for this bill: the one that is still open, or a new one. Two
 * can exist when two tabs ask at once; the relay takes money for only one.
 */
export async function openRequestCheckout(
  bill: PaymentRequest,
): Promise<{ ok: true; path: string } | CheckoutFailure> {
  if (bill.status !== "open") {
    return failure("invalid_state", "This bill is no longer open.", 409);
  }
  const [open] = await db
    .select({ id: checkoutSessions.id, clientSecret: checkoutSessions.clientSecret })
    .from(checkoutSessions)
    .where(
      and(
        eq(checkoutSessions.paymentRequestId, bill.id),
        inArray(checkoutSessions.status, [...OPEN_STATUSES]),
        eq(checkoutSessions.amount, bill.amount),
        isNull(checkoutSessions.relayTxHash),
        // Anybody with the old id can restart a checkout and then holds its key.
        isNull(checkoutSessions.restartedFrom),
        // Enough time left to sign.
        gt(checkoutSessions.expiresAt, new Date(Date.now() + 5 * 60_000)),
      ),
    )
    .orderBy(desc(checkoutSessions.createdAt))
    .limit(1);
  if (open) return { ok: true, path: checkoutPath(open) };

  const [customer] = bill.customerId
    ? await db
        .select({ customerId: customers.customerId })
        .from(customers)
        .where(eq(customers.id, bill.customerId))
    : [];
  const created = await createCheckoutSession({
    organizationId: bill.organizationId,
    livemode: bill.livemode,
    productId: bill.id,
    currency: { networkKey: bill.networkKey, tokenSymbol: bill.tokenSymbol },
    customerId: customer?.customerId ?? null,
    contact: contactOf(bill),
    paymentRequestId: bill.id,
    ttlMs: SESSION_TTL_MS,
  });
  return created.ok ? { ok: true, path: checkoutPath(created.session) } : created;
}
