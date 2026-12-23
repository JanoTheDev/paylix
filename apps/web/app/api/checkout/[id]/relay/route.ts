import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import type { Hex } from "viem";
import {
  checkoutSessions,
  coupons,
  products,
  type CheckoutSession,
} from "@paylix/db/schema";
import { isPublicCheckout } from "@paylix/db/public-checkout";
import { BLOCKLIST_MESSAGE, findBlocklistMatch } from "@/lib/blocklist";
import { loadOrgBlocklist } from "@/lib/blocklist-load";
import { db } from "@/lib/db";
import { resolveDeploymentForMode, type WebDeployment } from "@/lib/deployment";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import {
  RelayRejectedError,
  safeMessage,
  sendFromRelayer,
  settleRelay,
  type SignedTransaction,
} from "@/lib/relayer";
import {
  endsUnpaid,
  finishChange,
  holdOldCharge,
  loadChange,
  releaseOldCharge,
  withoutKeptCoupon,
} from "@/lib/subscription-change";
import { checkoutProof } from "../../../_shared/checkout-token";
import { limitVisitor } from "../../../_shared/client-ip";
import { readJsonBody } from "../../../_shared/http";
import { isUuid } from "../../../_shared/pagination";
import { releaseRelay } from "@paylix/db/relay-state";
import { checkPaymentOnChain, checkTrialOnChain, paymentCall, permitCall } from "./chain";
import { requireFunds, settleEarlierPayments, settleOtherPayments } from "./dedup";
import { chargeRunning, RelayError, unavailable, unreachable } from "./errors";
import { acquireRelayLock, releaseRelayLock } from "./lock";
import { replaceRelay, storeRelay } from "./store";
import { termsOf, verifyIntent, type ProductTerms, type Terms } from "./terms";
import { requireTrialBuyer, startTrial, trialSeconds } from "./trial";
import {
  parseRelayBody,
  validateDeadline,
  validateSessionForRelay,
  validateTrialDeadline,
  type ValidatedRelayInput,
  type ValidationError,
} from "./validation";

/**
 * Takes the buyer's signatures and either starts a free trial or sends the
 * payment, paying the gas for it. Answers as soon as the network has the
 * transaction; the indexer completes the checkout once it is confirmed.
 *
 * Anybody with the checkout id can pay it: the signatures are checked against
 * the stored checkout before anything happens. What moves no money now (a trial,
 * a change of plan) needs the key of the buyer's link as well.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    if (!isUuid(id)) throw refused({ code: "session_not_found" }, 404);
    requireRoom(await limitVisitor("relay", request, 10));
    const [checkout] = await db
      .select({ id: checkoutSessions.id, clientSecret: checkoutSessions.clientSecret })
      .from(checkoutSessions)
      .where(eq(checkoutSessions.id, id));
    if (!checkout) throw refused({ code: "session_not_found" }, 404);
    // Whoever has only the id must not use up the tries of the buyer.
    const holder = checkoutProof(request, checkout) ? "buyer" : "anybody";
    await limit(`relay-checkout:${id}:${holder}`, 30);
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = parseRelayBody(body.data as Parameters<typeof parseRelayBody>[0]);
    if (!parsed.ok) throw refused(parsed.error, 400);

    await requireNothingSent(id);
    const lock = await acquireRelayLock(db, id);
    if (!lock) {
      throw new RelayError(
        "relay_in_flight",
        "Another payment for this checkout is being sent.",
        409,
      );
    }
    try {
      return NextResponse.json(await relay(request, id, lock, parsed.value));
    } finally {
      // Does nothing once the payment is stored: that ends the lock itself.
      await releaseRelayLock(db, id, lock).catch((err) =>
        console.error("[relay] lock not released:", safeMessage(err)),
      );
    }
  } catch (err) {
    if (err instanceof RelayError) return answer(err);
    console.error(`[relay] checkout ${id} failed:`, safeMessage(err));
    return answer(
      new RelayError("internal_error", "Something went wrong. Nothing was charged.", 500),
    );
  }
}

/** Handles one checkout while this request holds its lock. */
async function relay(request: Request, id: string, lock: Date, input: ValidatedRelayInput) {
  // Read under the lock: from here on nobody can change the checkout.
  const { session, product } = await loadCheckout(id);
  const open = validateSessionForRelay(session);
  if (!open.ok) throw refused(open.error, 409);

  const deployment = deploymentFor(session);
  // Another plan or wallet starts when the paid period ends, and has no trial.
  const change = await loadChange(session);
  if (change && !change.ok) throw new RelayError(change.code, change.message, change.status);
  const trialLength = session.type === "subscription" ? trialSeconds(product) : 0;
  const trialEndsAt = change
    ? change.startsAt
    : trialLength > 0 && !input.acceptPaid
      ? new Date(Date.now() + trialLength * 1000)
      : null;
  // Without it, who only knows the id could keep the customer's old one held.
  const needsLink =
    change ||
    trialEndsAt ||
    (session.type === "subscription" &&
      !isPublicCheckout(session) &&
      (await endsUnpaid(session, input.buyer)));
  if (needsLink && !checkoutProof(request, session)) {
    throw new RelayError(
      "checkout_token_required",
      "Open the checkout link you were given again.",
      401,
    );
  }

  const terms = termsOf(session, product, input, deployment, trialEndsAt !== null);
  const deadline = trialEndsAt
    ? validateTrialDeadline(input.deadline, trialEndsAt)
    : validateDeadline(input.deadline);
  if (!deadline.ok) throw refused(deadline.error, 400);
  const intentSignature = await verifyIntent(terms, input, deployment.chainId);
  if (terms.isSubscription) {
    await settleEarlierPayments(
      { ...session, buyerWallet: input.buyer, customerIdentifier: session.customerId },
      session,
    );
  }

  if (trialEndsAt) {
    const [email] = await Promise.all([
      change ? null : requireTrialBuyer(session, input.buyer, deployment),
      requireNotBlocked(session, input.buyer),
      checkTrialOnChain(terms, input, deployment),
    ]);
    if (change) await limitChanges(change.old.customerId);
    const started = await startTrial({
      session,
      lock,
      terms,
      input,
      intentSignature,
      trialEndsAt,
      email,
      change,
    });
    await approveNow(session, terms, input, deployment);
    // Not waited for: it takes a block, and the keeper finishes what fails here.
    if (change) {
      void finishChange(change).catch((err) =>
        console.error("[relay] old subscription not ended yet:", safeMessage(err)),
      );
    }
    return started;
  }

  const data = paymentCall(terms, input, intentSignature);
  const [{ gas, balance }] = await Promise.all([
    checkPaymentOnChain(terms, input, data, deployment),
    requireNotBlocked(session, input.buyer),
  ]);
  await settleOtherPayments(session, input.buyer, balance);
  if (change) await limitChanges(change.old.customerId);
  const held = change && (await holdOldCharge(change, input.deadline));
  if (change && !held) {
    throw chargeRunning();
  }
  try {
    const paid = change ? withoutKeptCoupon(session, change) : session;
    return { txHash: await send(paid, lock, input, terms, { data, gas, balance }, deployment) };
  } catch (err) {
    if (change && held) await releaseOldCharge(change, held);
    throw err;
  }
}

/**
 * Any other approval the buyer signs for this token during the trial would make
 * the stored one worthless, so it goes on chain now. The trial also stands
 * without it: the first charge brings the approval along again.
 */
async function approveNow(
  session: CheckoutSession,
  terms: Terms,
  input: ValidatedRelayInput,
  deployment: WebDeployment,
): Promise<void> {
  try {
    await requireGasAllowance(session);
    await sendFromRelayer(
      deployment,
      { to: terms.token, data: permitCall(terms, input), gas: 100_000n },
      async () => {},
    );
  } catch (err) {
    console.error("[relay] trial approval not sent:", safeMessage(err));
  }
}

async function send(
  session: CheckoutSession,
  lock: Date,
  { buyer, deadline }: ValidatedRelayInput,
  terms: Terms,
  { balance, ...call }: { data: Hex; gas: bigint; balance: bigint },
  deployment: WebDeployment,
): Promise<Hex> {
  let stored: SignedTransaction | null = null;
  try {
    const { hash } = await sendFromRelayer(
      deployment,
      { to: terms.contract, ...call },
      async (signed) => {
        const previous = stored;
        await db.transaction(async (tx) => {
          if (previous) return replaceRelay(tx, session.id, previous.hash, signed);
          await requireFunds(tx, session, buyer, balance);
          await storeRelay(tx, session, lock, buyer, signed, deadline);
          // Last, so that a refused checkout uses up nothing.
          await requireGasAllowance(session);
        });
        stored = signed;
      },
    );
    return hash;
  } catch (err) {
    // Reached only when nothing was sent, so the buyer may simply try again.
    const unsent = stored as SignedTransaction | null;
    if (unsent) await db.transaction((tx) => releaseRelay(tx, session.id, unsent.hash));
    if (err instanceof RelayError) throw err;
    console.error("[relay] not sent:", safeMessage(err));
    throw err instanceof RelayRejectedError ? unavailable() : unreachable();
  }
}

/** One checkout, one transaction: looks up the one before allowing another. */
async function requireNothingSent(id: string): Promise<void> {
  const [session] = await db
    .select({ txHash: checkoutSessions.relayTxHash })
    .from(checkoutSessions)
    .where(eq(checkoutSessions.id, id));
  if (!session?.txHash) return;

  const state = await settleRelay(id);
  if (state === "pending" || state === "confirmed") {
    throw new RelayError("session_already_relayed", "The payment was already sent.", 409, {
      txHash: session.txHash,
    });
  }
}

async function loadCheckout(
  id: string,
): Promise<{ session: CheckoutSession; product: ProductTerms }> {
  const [row] = await db
    .select({
      session: checkoutSessions,
      billingInterval: products.billingInterval,
      trialDays: products.trialDays,
      trialMinutes: products.trialMinutes,
      coupon: { duration: coupons.duration, durationInCycles: coupons.durationInCycles },
    })
    .from(checkoutSessions)
    .innerJoin(products, eq(checkoutSessions.productId, products.id))
    .leftJoin(coupons, eq(checkoutSessions.appliedCouponId, coupons.id))
    .where(eq(checkoutSessions.id, id))
    // Waits for a change of the interval that did not see our lock yet.
    .for("share", { of: products });
  if (!row) throw refused({ code: "session_not_found" }, 404);
  const { session, ...product } = row;
  return { session, product };
}

function deploymentFor(session: CheckoutSession): WebDeployment {
  try {
    return resolveDeploymentForMode(session.livemode);
  } catch (err) {
    console.error("[relay] no deployment:", safeMessage(err));
    throw new RelayError("network_unavailable", "This server does not offer this network.", 409);
  }
}

async function requireNotBlocked(session: CheckoutSession, buyer: Hex): Promise<void> {
  const entries = await loadOrgBlocklist(session.organizationId, session.livemode);
  const hit = findBlocklistMatch({
    wallet: buyer,
    email: session.buyerEmail,
    country: session.buyerCountry,
    entries,
  });
  if (hit) throw new RelayError("blocked", BLOCKLIST_MESSAGE, 403);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The operator pays the gas, so one team cannot spend all of it. */
async function requireGasAllowance(session: CheckoutSession): Promise<void> {
  const team = `${session.organizationId}:${session.livemode ? "live" : "test"}`;
  await limit(`relay-team:${team}`, 120);
  await limit(
    `relay-team-day:${team}`,
    Number(process.env.RELAYER_DAILY_LIMIT_PER_TEAM) || 5_000,
    DAY_MS,
  );
}

/** Every change costs the operator gas, and the shop's allowance is for its buyers. */
const limitChanges = (customerId: string) => limit(`relay-change:${customerId}`, 5, DAY_MS);

async function limit(key: string, max: number, windowMs = 60_000): Promise<void> {
  requireRoom(await checkRateLimitAsync(key, max, windowMs));
}

function requireRoom({ ok, retryAfterMs }: { ok: boolean; retryAfterMs?: number }): void {
  if (ok) return;
  const seconds = Math.ceil((retryAfterMs ?? 0) / 1000);
  throw new RelayError("rate_limited", `Too many requests. Retry in ${seconds}s`, 429, {
    retryAfter: seconds,
  });
}

/** Texts for the refusals that only have a code. */
const TEXTS: Partial<Record<ValidationError["code"], string>> = {
  session_not_found: "The checkout does not exist.",
  session_expired: "The checkout has expired.",
  session_not_payable: "The checkout can no longer be paid.",
  session_already_relayed: "The payment was already sent.",
  deadline_passed: "The signature has expired. Please sign again.",
  deadline_out_of_window: "The signature is valid for too long. Please sign again.",
};

function refused(error: ValidationError, status: number): RelayError {
  const { code, ...rest } = error;
  const message = "message" in rest ? rest.message : (TEXTS[code] ?? code);
  return new RelayError(code, message, status);
}

function answer(error: RelayError): NextResponse {
  const { retryAfter, ...extra } = error.extra;
  return NextResponse.json(
    { error: { code: error.code, message: error.message }, ...extra },
    {
      status: error.status,
      headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined,
    },
  );
}
