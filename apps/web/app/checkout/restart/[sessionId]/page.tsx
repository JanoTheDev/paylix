import { checkoutSessions } from "@paylix/db/schema";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { RotateCcw, XCircle } from "lucide-react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { limitVisitor } from "@/app/api/_shared/client-ip";
import { isUuid } from "@/app/api/_shared/pagination";
import { Button } from "@/components/ui/button";
import { classifyRestart } from "@/lib/checkout-restart";
import { checkoutPath, createCheckoutSession } from "@/lib/checkout-sessions";
import { db } from "@/lib/db";
import { isHttpUrl } from "@/lib/http-url";
import { checkRateLimitAsync } from "@/lib/rate-limit";

interface RestartPageProps {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ problem?: string }>;
}

const SESSION_TTL_MS = 30 * 60 * 1000;
const RESTART_COOKIE = "paylix_restart";

/** Reasons a new checkout could not be made, in the buyer's words. */
const PROBLEMS: Record<string, string> = {
  link_exhausted: "This payment link has been paid as often as it can be.",
  invalid_state: "This bill is no longer open.",
  rate_limited: "Too many requests. Please wait a minute and try again.",
  subscription_change:
    "This checkout was for changing a subscription. Please start the change again from your customer portal.",
  fee_unavailable: "The payment network did not answer. Please try again in a moment.",
};
const DEFAULT_PROBLEM =
  "This product can't be bought right now. Please contact the merchant.";

function NotFoundCard() {
  return (
    <div className="w-full max-w-[480px] rounded-xl border border-border bg-surface-1 p-8 text-center">
      <div className="mb-3 flex justify-center">
        <XCircle size={40} strokeWidth={1.5} className="text-destructive" />
      </div>
      <h1 className="mb-2 text-xl font-semibold tracking-tight">
        Checkout not found
      </h1>
      <p className="text-sm leading-relaxed text-foreground-muted">
        This restart link does not resolve to any checkout session.
      </p>
    </div>
  );
}

/**
 * Cloning a terminal session is a mutation, so it runs behind an explicit
 * POST (server action) rather than in the render path. A page render is not
 * guaranteed to happen once — link prefetch, a bot crawl, or a refresh would
 * each have minted an orphan checkout session.
 */
async function createRestartSession(formData: FormData) {
  "use server";

  const sessionId = String(formData.get("sessionId") ?? "");
  // Render the not-found boundary rather than returning silently — a form
  // submit that appears to do nothing is worse than an explicit dead end.
  if (!isUuid(sessionId)) notFound();

  const [session] = await db
    .select()
    .from(checkoutSessions)
    .where(eq(checkoutSessions.id, sessionId))
    .limit(1);

  const now = new Date();
  const action = classifyRestart(
    session ? { status: session.status, expiresAt: session.expiresAt } : null,
    now,
  );

  if (action === "not_found") notFound();
  // Re-check on submit: the source session may have become reusable between
  // the render and the click.
  if (action === "reuse") redirect(`/checkout/${sessionId}`);

  const problem = (code: string) => redirect(`/checkout/restart/${session.id}?problem=${code}`);
  // As a normal checkout it would start a second subscription next to the old one.
  if (session.replacesSubscriptionId) problem("subscription_change");

  // A second click gets the same new checkout, but only in the browser that made
  // it: the old id is no secret, and the new link opens the buyer's checkout.
  const jar = await cookies();
  const mine = jar.get(RESTART_COOKIE)?.value;
  const [existing] = mine
    ? await db
        .select({ id: checkoutSessions.id, clientSecret: checkoutSessions.clientSecret })
        .from(checkoutSessions)
        .where(
          and(
            eq(checkoutSessions.clientSecret, mine),
            eq(checkoutSessions.restartedFrom, session.id),
            inArray(checkoutSessions.status, ["active", "viewed", "awaiting_currency"]),
            isNull(checkoutSessions.relayTxHash),
            gt(checkoutSessions.expiresAt, now),
          ),
        )
        .limit(1)
    : [];
  if (existing) redirect(checkoutPath(existing));

  const visitor = new Request("http://restart", { headers: await headers() });
  const limits = [
    await limitVisitor("restart", visitor, 30),
    await checkRateLimitAsync(`restart-session:${session.id}`, 30, 60_000),
  ];
  if (limits.some((limit) => !limit.ok)) problem("rate_limited");

  // Today's price, wallet and fee. The coupon is checked again and dropped when
  // it is used up; the buyer's details are not copied, because anybody with the
  // old link can get here.
  const restart = (currency: { networkKey: string; tokenSymbol: string } | null) =>
    createCheckoutSession({
      organizationId: session.organizationId,
      livemode: session.livemode,
      productId: session.productId,
      currency,
      ttlMs: SESSION_TTL_MS,
      customerId: session.customerId,
      quantity: session.quantity,
      successUrl: session.successUrl && isHttpUrl(session.successUrl) ? session.successUrl : null,
      cancelUrl: session.cancelUrl && isHttpUrl(session.cancelUrl) ? session.cancelUrl : null,
      metadata: session.metadata ?? {},
      couponId: session.appliedCouponId,
      paymentLinkId: session.paymentLinkId,
      paymentRequestId: session.paymentRequestId,
      restartedFrom: session.id,
    });

  const { networkKey, tokenSymbol } = session;
  let created = await restart(networkKey && tokenSymbol ? { networkKey, tokenSymbol } : null);
  // The old currency may be gone while the product still sells in another.
  if (!created.ok && networkKey && ["price_not_available", "network_unavailable"].includes(created.code)) {
    created = await restart(null);
  }
  if (!created.ok) return problem(created.code);
  jar.set(RESTART_COOKIE, created.session.clientSecret, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: `/checkout/restart/${session.id}`,
    maxAge: SESSION_TTL_MS / 1000,
  });
  redirect(checkoutPath(created.session));
}

export default async function RestartPage({ params, searchParams }: RestartPageProps) {
  const { sessionId } = await params;
  const { problem } = await searchParams;
  if (!isUuid(sessionId)) return <NotFoundCard />;

  const [session] = await db
    .select({
      status: checkoutSessions.status,
      expiresAt: checkoutSessions.expiresAt,
      replacesSubscriptionId: checkoutSessions.replacesSubscriptionId,
    })
    .from(checkoutSessions)
    .where(eq(checkoutSessions.id, sessionId))
    .limit(1);

  const action = classifyRestart(
    session
      ? {
          status: session.status,
          expiresAt: session.expiresAt,
        }
      : null,
    new Date(),
  );

  if (action === "not_found") {
    return <NotFoundCard />;
  }

  if (action === "reuse") {
    redirect(`/checkout/${sessionId}`);
  }

  if (session.replacesSubscriptionId) {
    return (
      <div className="w-full max-w-[480px] rounded-xl border border-border bg-surface-1 p-8 text-center">
        <div className="mb-3 flex justify-center">
          <RotateCcw size={40} strokeWidth={1.5} className="text-foreground-dim" />
        </div>
        <h1 className="mb-2 text-xl font-semibold tracking-tight">Start the change again</h1>
        <p className="text-sm leading-relaxed text-foreground-muted">
          {PROBLEMS.subscription_change}
        </p>
      </div>
    );
  }

  // action === "create_new" — the source session is terminal. Ask before
  // cloning it so nothing is written on a bare GET.
  return (
    <div className="w-full max-w-[480px] rounded-xl border border-border bg-surface-1 p-8 text-center">
      <div className="mb-3 flex justify-center">
        <RotateCcw size={40} strokeWidth={1.5} className="text-foreground-dim" />
      </div>
      <h1 className="mb-2 text-xl font-semibold tracking-tight">
        Start a new checkout
      </h1>
      <p className="text-sm leading-relaxed text-foreground-muted">
        The original payment session is no longer active. We&apos;ll create a
        fresh one for the same product.
      </p>
      {problem && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {Object.hasOwn(PROBLEMS, problem) ? PROBLEMS[problem] : DEFAULT_PROBLEM}
        </p>
      )}
      <form action={createRestartSession} className="mt-6">
        <input type="hidden" name="sessionId" value={sessionId} />
        <Button type="submit" size="lg" className="w-full">
          Start a new checkout
        </Button>
      </form>
    </div>
  );
}
