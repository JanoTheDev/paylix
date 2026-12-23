import {
  type CheckoutSession,
  checkoutSessions,
  type Product,
  products,
  type Subscription,
} from "@paylix/db/schema";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { hasBearer } from "@/lib/api-auth";
import { apiError } from "@/lib/api-error";
import type { CheckoutFailure } from "@/lib/checkout-sessions";
import { db } from "@/lib/db";
import { type Caller, resolveCaller } from "@/lib/require-active-org";
import {
  type CheckoutProof,
  checkoutProof,
  withCheckoutCookie,
} from "../../_shared/checkout-token";
import { STALE_LOCK_MS } from "./relay/lock";

/**
 * States in which a session can still be paid or changed. `abandoned` is one
 * of them: the page reports it when the tab closes, and a buyer who comes back
 * must be able to go on.
 */
export const OPEN_STATUSES = [
  "active",
  "awaiting_currency",
  "viewed",
  "abandoned",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const notFound = () => apiError("not_found", "Checkout session not found", 404);

export function failed(result: CheckoutFailure): NextResponse {
  return apiError(result.code, result.message, result.status);
}

type InFlight = Pick<CheckoutSession, "status" | "relayTxHash" | "relayInFlightAt">;

/** Is a payment being sent, or sent and not confirmed yet? */
export function isRelayInFlight(session: InFlight): boolean {
  return (
    session.status === "relaying" ||
    session.relayTxHash !== null ||
    (session.relayInFlightAt !== null &&
      session.relayInFlightAt.getTime() > Date.now() - STALE_LOCK_MS)
  );
}

/**
 * Is a payment for this product under way? The subscription contract charges
 * the interval the buyer signed, and the indexer compares it with the
 * product's, so type and interval must stay as they are until it is recorded.
 */
export async function hasPaymentUnderWay(tx: Tx, productId: string): Promise<boolean> {
  const [session] = await tx
    .select({ id: checkoutSessions.id })
    .from(checkoutSessions)
    .where(
      and(
        eq(checkoutSessions.productId, productId),
        or(
          eq(checkoutSessions.status, "relaying"),
          and(
            inArray(checkoutSessions.status, [...OPEN_STATUSES]),
            gt(checkoutSessions.relayInFlightAt, new Date(Date.now() - STALE_LOCK_MS)),
          ),
        ),
      ),
    )
    .limit(1);
  return !!session;
}

export function isOpen(status: CheckoutSession["status"]): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(status);
}

/** Past its time and not being paid. */
export function hasExpired(session: InFlight & Pick<CheckoutSession, "expiresAt">): boolean {
  return (
    session.status === "expired" ||
    (isOpen(session.status) &&
      session.expiresAt.getTime() <= Date.now() &&
      !isRelayInFlight(session))
  );
}

/** What a paid checkout may say about its subscription. An end that was asked for counts as one. */
export function subscriptionState(
  subscription: Pick<Subscription, "status" | "trialEndsAt" | "cancelRequestedAt"> | null,
) {
  return (
    subscription && {
      status: subscription.cancelRequestedAt ? ("cancelled" as const) : subscription.status,
      trialEndsAt: subscription.trialEndsAt?.toISOString() ?? null,
    }
  );
}

/** Why a session cannot be changed now, or null. */
function refuseEdit(session: CheckoutSession): NextResponse | null {
  if (hasExpired(session)) {
    return apiError("session_expired", "Checkout session has expired", 410);
  }
  if (isRelayInFlight(session)) {
    return apiError(
      "relay_in_flight",
      "A payment is being submitted for this session",
      409,
    );
  }
  if (!isOpen(session.status)) {
    return apiError(
      "invalid_state",
      `Checkout session is '${session.status}' and can no longer be modified`,
      409,
    );
  }
  return null;
}

/**
 * A route of one checkout, for the buyer (no caller) or a team's secret key. A
 * key is judged first, a wrong one never gets the public answer, and what is
 * left of its allowance goes on every answer, refusals too.
 */
export function checkoutRoute(
  handler: (request: Request, id: string, caller: Caller | null) => Promise<Response>,
) {
  return async (
    request: Request,
    { params }: { params: Promise<{ id: string }> },
  ): Promise<Response> => {
    const caller = hasBearer(request.headers) ? await resolveCaller({ allowKey: true }) : null;
    if (caller && !caller.ok) return caller.response;
    const response = await handler(request, (await params).id, caller);
    for (const [name, value] of Object.entries(caller?.rateLimitHeaders ?? {})) {
      response.headers.set(name, value);
    }
    return response;
  };
}

/**
 * Loads a session for somebody who wants to change it: the holder of the
 * buyer's link, or the owning team with a secret key.
 */
export async function openForEdit(
  request: Request,
  id: string,
  caller: Caller | null,
): Promise<
  | {
      ok: true;
      session: CheckoutSession;
      product: Product;
      proof: CheckoutProof;
    }
  | { ok: false; response: Response }
> {
  if (!UUID.test(id)) return { ok: false, response: notFound() };
  const [row] = await db
    .select({ session: checkoutSessions, product: products })
    .from(checkoutSessions)
    .innerJoin(products, eq(checkoutSessions.productId, products.id))
    .where(eq(checkoutSessions.id, id));

  let proof: CheckoutProof = null;
  if (caller) {
    if (
      row?.session.organizationId !== caller.organizationId ||
      row.session.livemode !== caller.livemode
    ) {
      return { ok: false, response: notFound() };
    }
  } else {
    if (!row) return { ok: false, response: notFound() };
    proof = checkoutProof(request, row.session);
    if (!proof) {
      return {
        ok: false,
        response: apiError(
          "checkout_token_required",
          "Open the checkout link you were given again.",
          401,
        ),
      };
    }
  }

  const refused = refuseEdit(row.session);
  if (refused) return { ok: false, response: refused };
  return { ok: true, ...row, proof };
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Patch = Partial<typeof checkoutSessions.$inferInsert>;

/**
 * Changes an open session. The row is locked while the new values are worked
 * out from it, so two edits cannot mix and an edit cannot slip under a payment
 * that has started.
 */
export async function editSession(
  id: string,
  change: (session: CheckoutSession, tx: Tx) => Promise<{ ok: true; patch: Patch } | CheckoutFailure>,
): Promise<{ ok: true; session: CheckoutSession } | { ok: false; response: NextResponse }> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(checkoutSessions)
      .where(eq(checkoutSessions.id, id))
      .for("update");
    if (!current) return { ok: false as const, response: notFound() };
    const refused = refuseEdit(current);
    if (refused) return { ok: false as const, response: refused };

    const changed = await change(current, tx);
    if (!changed.ok) return { ok: false as const, response: failed(changed) };
    if (Object.keys(changed.patch).length === 0) {
      return { ok: true as const, session: current };
    }
    const [session] = await tx
      .update(checkoutSessions)
      .set(changed.patch)
      .where(
        and(eq(checkoutSessions.id, id), inArray(checkoutSessions.status, [...OPEN_STATUSES])),
      )
      .returning();
    return { ok: true as const, session };
  });
}

/** The figures every edit answers with, as strings so no digit is lost. */
export function moneyOf(session: CheckoutSession) {
  return {
    amount: session.amount.toString(),
    subtotalAmount: session.subtotalAmount?.toString() ?? null,
    discountAmount: session.discountAmount?.toString() ?? null,
    taxAmount: session.taxAmount?.toString() ?? null,
    taxRateBps: session.taxRateBps,
    taxLabel: session.taxLabel,
  };
}

export function editAnswer(
  body: Record<string, unknown>,
  sessionId: string,
  proof: CheckoutProof,
): NextResponse {
  return withCheckoutCookie(NextResponse.json(body), sessionId, proof);
}
