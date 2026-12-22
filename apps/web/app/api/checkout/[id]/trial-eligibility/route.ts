import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { checkoutSessions, products } from "@paylix/db/schema";
import { getToken, type NetworkKey } from "@paylix/config/networks";
import { checkExistingSubscription, settleEarlierPayments } from "../relay/dedup";
import { trialSeconds } from "../relay/trial";
import { safeMessage } from "@/lib/relayer";
import { normalizeEmail } from "@/lib/email-normalize";
import { checkWalletActivity } from "@/lib/wallet-activity";
import { resolveDeploymentForMode } from "@/lib/deployment";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { limitVisitor } from "../../../_shared/client-ip";
import { isUuid } from "../../../_shared/pagination";

/**
 * Whether the buyer at this checkout can still take the free trial.
 *
 * Unauthenticated by necessity (public checkout page), so two things are
 * deliberately tight:
 *
 *  - **Rate limited per IP and per session.** Each call fires two RPC reads
 *    via `checkWalletActivity`, so without a limit this doubles as an
 *    unmetered proxy against the configured node.
 *  - **The email is read from the session, not the query string.** An
 *    attacker-supplied `?email=` turned the `eligible` flag into a
 *    membership check against the merchant's whole customer list — the
 *    trial dedup matches across *all* subscription statuses, including
 *    cancelled.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const url = new URL(request.url);
  const buyer = url.searchParams.get("buyer");

  if (!isUuid(id)) return notFound();
  const ipLimit = await limitVisitor("trial-eligibility", request, 20);
  if (!ipLimit.ok) {
    return rateLimited(ipLimit.retryAfterMs);
  }
  const sessionLimit = await checkRateLimitAsync(
    `trial-eligibility-session:${id}`,
    20,
    60_000,
  );
  if (!sessionLimit.ok) {
    return rateLimited(sessionLimit.retryAfterMs);
  }

  if (!buyer || !/^0x[0-9a-fA-F]{40}$/.test(buyer)) {
    return NextResponse.json(
      { error: { code: "invalid_buyer" } },
      { status: 400 },
    );
  }

  const [session] = await db
    .select({
      organizationId: checkoutSessions.organizationId,
      livemode: checkoutSessions.livemode,
      productId: checkoutSessions.productId,
      customerId: checkoutSessions.customerId,
      buyerEmail: checkoutSessions.buyerEmail,
      type: checkoutSessions.type,
      networkKey: checkoutSessions.networkKey,
      tokenSymbol: checkoutSessions.tokenSymbol,
      trialDays: products.trialDays,
      trialMinutes: products.trialMinutes,
    })
    .from(checkoutSessions)
    .innerJoin(products, eq(checkoutSessions.productId, products.id))
    .where(eq(checkoutSessions.id, id));

  if (!session) return notFound();

  // Only the email already stored on the session counts. Anything in the
  // query string is ignored.
  const storedEmail = session.buyerEmail?.trim();
  const normalizedEmail = storedEmail ? normalizeEmail(storedEmail) : null;

  const productHasTrial = session.type === "subscription" && trialSeconds(session) > 0;

  if (!productHasTrial) {
    return NextResponse.json({ eligible: false, productHasTrial: false });
  }

  if (session.networkKey && session.tokenSymbol) {
    if (schemeOf(session.networkKey, session.tokenSymbol) !== "eip2612") {
      return NextResponse.json({
        eligible: false,
        productHasTrial: true,
        reason: "token_not_supported",
      });
    }
    let rpcUrl: string;
    try {
      rpcUrl = resolveDeploymentForMode(session.livemode).rpcUrl;
    } catch (err) {
      console.error("[trial-eligibility] no deployment:", safeMessage(err));
      return NextResponse.json({ error: { code: "network_unavailable" } }, { status: 409 });
    }
    const wallet = await checkWalletActivity({
      address: buyer as `0x${string}`,
      networkKey: session.networkKey,
      tokenSymbol: session.tokenSymbol,
      rpcUrl,
    });
    if (!wallet.active) {
      return NextResponse.json({
        eligible: false,
        productHasTrial: true,
        reason: "wallet_inactive",
      });
    }
  }

  const who = {
    organizationId: session.organizationId,
    livemode: session.livemode,
    productId: session.productId,
    buyerWallet: buyer,
    customerIdentifier: session.customerId,
  };
  await settleEarlierPayments(who);
  const dedup = await checkExistingSubscription({
    ...who,
    buyerEmail: normalizedEmail,
    intent: "trial",
  });

  return NextResponse.json({
    eligible: !dedup.exists,
    productHasTrial: true,
  });
}

/** A trial keeps an approval until its end, which only these tokens allow. */
function schemeOf(networkKey: string, tokenSymbol: string): string | null {
  try {
    return getToken(networkKey as NetworkKey, tokenSymbol).signatureScheme;
  } catch {
    return null;
  }
}

function notFound() {
  return NextResponse.json({ error: { code: "session_not_found" } }, { status: 404 });
}

function rateLimited(retryAfterMs: number | undefined) {
  const retryAfter = String(Math.ceil((retryAfterMs ?? 0) / 1000));
  return NextResponse.json(
    {
      error: {
        code: "rate_limited",
        message: `Too many requests. Retry in ${retryAfter}s`,
      },
    },
    { status: 429, headers: { "Retry-After": retryAfter } },
  );
}
