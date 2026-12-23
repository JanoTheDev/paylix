import { isPublicCheckout } from "@paylix/db/public-checkout";
import {
  type CheckoutSession,
  checkoutSessions,
  coupons,
  customers,
  paymentRequests,
  payments,
  products,
  subscriptions,
} from "@paylix/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { hasBearer } from "@/lib/api-auth";
import { apiError } from "@/lib/api-error";
import { failure, priceFor } from "@/lib/checkout-sessions";
import { db } from "@/lib/db";
import { normalizeEmail } from "@/lib/email-normalize";
import { signPortalToken } from "@/lib/portal-tokens";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { settleRelay } from "@/lib/relayer";
import { resolveCaller } from "@/lib/require-active-org";
import { checkoutProof, withCheckoutCookie } from "../../_shared/checkout-token";
import { limitVisitor } from "../../_shared/client-ip";
import { parseWith, readJsonBody } from "../../_shared/http";
import {
  editAnswer,
  editSession,
  hasExpired,
  moneyOf,
  notFound,
  openForEdit,
  subscriptionState,
  type Tx,
  withHeaders,
} from "./edit-session";

/** Blank means "the buyer cleared the field"; a missing field stays as it is. */
function optionalText<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    schema.nullish(),
  );
}

const customerFormSchema = z.object({
  firstName: optionalText(z.string().trim().max(100)),
  lastName: optionalText(z.string().trim().max(100)),
  email: optionalText(
    z.string().trim().max(254).email("email is not a valid address"),
  ),
  phone: optionalText(z.string().trim().max(32)),
  country: optionalText(
    z.string().trim().regex(/^[A-Za-z]{2}$/, "country must be a 2-letter ISO code"),
  ),
  taxId: optionalText(z.string().trim().max(64)),
});

const patchSchema = z.object({
  // "completed" is not accepted: only the indexer may say that money arrived.
  status: z.enum(["viewed", "abandoned"]).optional(),
  customer: customerFormSchema.optional(),
});

/** The success page is open for a moment, not for the life of the link. */
const PORTAL_LINK_MS = 60 * 60 * 1000;

function portalTokenFor(customerUuid: string): string | null {
  try {
    return signPortalToken(customerUuid);
  } catch (err) {
    console.error("[checkout] portal token unavailable:", err);
    return null;
  }
}

/**
 * May the holder of the checkout's key see the customer who paid? The key does
 * not say who paid: anybody can open a payment link, keep the key and pass the
 * checkout on. So either the merchant named the customer in a checkout of their
 * own, or this checkout made the record and there is nothing else in it.
 */
async function mayOpenCustomer(session: CheckoutSession, customerUuid: string): Promise<boolean> {
  // Everybody who got the link of a bill can hold the key of its checkout.
  if (session.paymentRequestId) return false;
  if (session.customerId) return !isPublicCheckout(session);
  const [[customer], [payment], [subscription]] = await Promise.all([
    db
      .select({ createdAt: customers.createdAt })
      .from(customers)
      .where(eq(customers.id, customerUuid)),
    db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.customerId, customerUuid),
          session.paymentId ? ne(payments.id, session.paymentId) : undefined,
        ),
      )
      .limit(1),
    db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.customerId, customerUuid),
          session.subscriptionId ? ne(subscriptions.id, session.subscriptionId) : undefined,
        ),
      )
      .limit(1),
  ]);
  return !!customer && customer.createdAt >= session.createdAt && !payment && !subscription;
}

/**
 * Has the payment been included in a block? "Seen" is for the screen only; the
 * session completes when the indexer has confirmed it. Asking also sends a
 * payment again that the network lost, and frees the session when it failed.
 */
async function relayState(
  session: CheckoutSession,
): Promise<{ seen?: true; reverted?: true }> {
  if (!session.relayTxHash || session.status === "completed") return {};
  const state = await settleRelay(session.id);
  if (state === "confirmed") return { seen: true };
  return state === "reverted" || state === "dropped" ? { reverted: true } : {};
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return notFound();

  // A key is judged as a key: a wrong one never gets the public answer.
  const caller = hasBearer(request.headers)
    ? await resolveCaller({ allowKey: true })
    : null;
  if (caller && !caller.ok) return caller.response;

  if (!caller) {
    const limit = await limitVisitor("checkout-get", request, 600);
    if (!limit.ok) return rateLimited(limit.retryAfterMs);
  }

  const [row] = await db
    .select({
      session: checkoutSessions,
      productName: products.name,
      productDescription: products.description,
      checkoutFields: products.checkoutFields,
      billingInterval: products.billingInterval,
      payerUuid: payments.customerId,
      subscription: {
        // A trial has a customer and no payment.
        customerId: subscriptions.customerId,
        status: subscriptions.status,
        trialEndsAt: subscriptions.trialEndsAt,
        cancelRequestedAt: subscriptions.cancelRequestedAt,
      },
      coupon: { duration: coupons.duration, durationInCycles: coupons.durationInCycles },
      billStatus: paymentRequests.status,
    })
    .from(checkoutSessions)
    .innerJoin(products, eq(checkoutSessions.productId, products.id))
    .leftJoin(payments, eq(checkoutSessions.paymentId, payments.id))
    .leftJoin(subscriptions, eq(checkoutSessions.subscriptionId, subscriptions.id))
    .leftJoin(coupons, eq(checkoutSessions.appliedCouponId, coupons.id))
    .leftJoin(paymentRequests, eq(checkoutSessions.paymentRequestId, paymentRequests.id))
    .where(eq(checkoutSessions.id, id));
  if (!row) return notFound();
  const { session, payerUuid, subscription, coupon, billStatus, ...product } = row;
  const customerUuid = payerUuid ?? subscription?.customerId ?? null;

  if (
    caller &&
    (session.organizationId !== caller.organizationId ||
      session.livemode !== caller.livemode)
  ) {
    return notFound();
  }

  // What the merchant attached is for the merchant and for the buyer's own link.
  const proof = caller ? null : checkoutProof(request, session);
  const trusted = !!caller || proof !== null;
  // Anybody who knows the old id can restart a checkout and gets a key for it.
  const seesMerchantData = !!caller || (proof !== null && !session.restartedFrom);
  const ownCustomer =
    proof && customerUuid && (await mayOpenCustomer(session, customerUuid)) ? customerUuid : null;
  const portalToken =
    ownCustomer &&
    session.status === "completed" &&
    session.completedAt &&
    Date.now() - session.completedAt.getTime() < PORTAL_LINK_MS
      ? portalTokenFor(ownCustomer)
      : null;

  // Paid through another checkout, or withdrawn: nothing is left to pay here.
  const closedBill =
    billStatus && billStatus !== "open" && !["relaying", "completed"].includes(session.status)
      ? billStatus
      : null;

  const response = NextResponse.json({
    id: session.id,
    status: closedBill || hasExpired(session) ? "expired" : session.status,
    bill: closedBill,
    ...moneyOf(session),
    discountCents: session.discountCents,
    coupon,
    quantity: session.quantity,
    networkKey: session.networkKey,
    tokenSymbol: session.tokenSymbol,
    type: session.type,
    merchantWallet: session.merchantWallet,
    customerId: seesMerchantData ? session.customerId : null,
    successUrl: session.successUrl,
    cancelUrl: session.cancelUrl,
    metadata: seesMerchantData ? (session.metadata ?? {}) : {},
    expiresAt: session.expiresAt,
    productId: session.productId,
    paymentId: session.paymentId,
    subscriptionId: trusted ? session.subscriptionId : null,
    subscription: trusted ? subscriptionState(subscription) : null,
    ...product,
    customerUuid: caller ? customerUuid : ownCustomer,
    livemode: session.livemode,
    // The buyer signs this ceiling; the page refuses to go on without it.
    maxFeeBps: session.maxFeeBps,
    portalToken,
    ...(await relayState(session)),
  });
  withHeaders(response, caller?.rateLimitHeaders ?? {});
  return withCheckoutCookie(response, id, proof);
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // One limit against going through ids, one against rewriting a session.
  const ipLimit = await limitVisitor("checkout-patch", request, 60);
  if (!ipLimit.ok) return rateLimited(ipLimit.retryAfterMs);

  const rawBody = await readJsonBody(request);
  if (!rawBody.ok) return rawBody.response;
  const parsed = parseWith(patchSchema, rawBody.data);
  if (!parsed.ok) return parsed.response;
  const { status, customer } = parsed.data;
  if (status === undefined && customer === undefined) {
    return apiError("invalid_request", "No valid fields to update");
  }

  const opened = await openForEdit(request, id);
  if (!opened.ok) return opened.response;
  // After the key check, so a stranger cannot use up the buyer's allowance.
  const sessionLimit = await checkRateLimitAsync(
    `checkout-patch-session:${id}`,
    20,
    60_000,
  );
  if (!sessionLimit.ok) return rateLimited(sessionLimit.retryAfterMs);

  const form = customer && {
    ...customer,
    ...(customer.email ? { email: normalizeEmail(customer.email) } : {}),
    ...(customer.country ? { country: customer.country.toUpperCase() } : {}),
  };

  const edited = await editSession(id, async (session, tx) => {
    if (
      session.paymentRequestId &&
      (form?.firstName || form?.lastName || form?.email || form?.phone)
    ) {
      return failure("not_supported", "The merchant wrote on the bill whom it is for.", 409);
    }
    const buyer = {
      buyerFirstName: session.buyerFirstName,
      buyerLastName: session.buyerLastName,
      buyerEmail: session.buyerEmail,
      buyerPhone: session.buyerPhone,
      buyerCountry: session.buyerCountry,
      buyerTaxId: session.buyerTaxId,
    };
    if (form?.firstName !== undefined) buyer.buyerFirstName = form.firstName;
    if (form?.lastName !== undefined) buyer.buyerLastName = form.lastName;
    if (form?.email !== undefined) buyer.buyerEmail = form.email;
    if (form?.phone !== undefined) buyer.buyerPhone = form.phone;
    if (form?.country !== undefined) buyer.buyerCountry = form.country;
    if (form?.taxId !== undefined) buyer.buyerTaxId = form.taxId;

    let money = {};
    if (form && session.networkKey && session.tokenSymbol) {
      const [coupon] = session.appliedCouponId
        ? await tx.select().from(coupons).where(eq(coupons.id, session.appliedCouponId))
        : [];
      const priced = await priceFor({
        product: opened.product,
        networkKey: session.networkKey,
        tokenSymbol: session.tokenSymbol,
        subtotal: session.subtotalAmount ?? session.amount,
        coupon: coupon ?? null,
        buyer: { country: buyer.buyerCountry, taxId: buyer.buyerTaxId },
        reader: tx,
      });
      if (!priced.ok) return priced;
      money = priced.price;
    }
    if (form) await updateCustomer(tx, session, form);

    return {
      ok: true,
      patch: {
        ...(form ? { ...buyer, ...money } : {}),
        ...(status === "abandoned"
          ? { status }
          : {
              // A session without a currency has to keep saying so.
              status: session.networkKey
                ? ("viewed" as const)
                : ("awaiting_currency" as const),
              viewedAt: session.viewedAt ?? new Date(),
            }),
      },
    };
  });
  if (!edited.ok) return edited.response;

  // The page signs `amount`, so it gets what is stored. No buyer details.
  return editAnswer(
    { ok: true, id, status: edited.session.status, ...moneyOf(edited.session) },
    id,
    opened.proof,
  );
}

/**
 * Buyer details also go to the merchant's customer record, but only when the
 * merchant made this session for that customer. A public link, a bill or a restart can
 * be opened by anybody, who must not be able to change someone else's email.
 */
async function updateCustomer(
  tx: Tx,
  session: CheckoutSession,
  form: Record<string, string | null | undefined>,
): Promise<void> {
  if (!session.customerId || isPublicCheckout(session)) return;
  const values = Object.fromEntries(
    Object.entries(form).filter(([, value]) => !!value),
  );
  if (Object.keys(values).length === 0) return;
  await tx
    .insert(customers)
    .values({
      organizationId: session.organizationId,
      livemode: session.livemode,
      customerId: session.customerId,
      ...values,
    })
    .onConflictDoUpdate({
      target: [customers.organizationId, customers.customerId, customers.livemode],
      set: values,
    });
}

function rateLimited(retryAfterMs: number | undefined): NextResponse {
  const retryAfter = String(Math.ceil((retryAfterMs ?? 0) / 1000));
  const response = apiError(
    "rate_limited",
    `Too many requests. Retry in ${retryAfter}s`,
    429,
  );
  response.headers.set("Retry-After", retryAfter);
  return response;
}

// navigator.sendBeacon can only POST.
export const POST = PATCH;
