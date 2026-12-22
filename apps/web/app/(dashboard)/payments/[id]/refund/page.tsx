import { getToken, type NetworkKey, resolveTokenAddress } from "@paylix/config/networks";
import { customers, payments, products, refundRequests } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { isUuid } from "@/app/api/_shared/pagination";
import { ErrorState, PageHeader, PageShell } from "@/components/paykit";
import { db } from "@/lib/db";
import { resolveDeploymentForMode } from "@/lib/deployment";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect, hasRole } from "@/lib/require-active-org";
import { RefundForm, type RefundToken } from "./refund-form";

/** The token as the server checks it, or null when it could not check a refund. */
function tokenOf(livemode: boolean, networkKey: string, symbol: string): RefundToken | null {
  try {
    const served = resolveDeploymentForMode(livemode);
    if (served.networkKey !== networkKey) return null;
    const token = getToken(networkKey as NetworkKey, symbol);
    if (token.decimals < 2) return null;
    return {
      symbol,
      decimals: token.decimals,
      address: symbol === "USDC" ? served.usdcAddress : resolveTokenAddress(token),
      chainId: served.chainId,
      networkName: served.network.displayLabel,
    };
  } catch {
    return null;
  }
}

export default async function RefundPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ request?: string | string[] }>;
}) {
  const [ctx, { id }, query] = await Promise.all([
    getActiveOrgOrRedirect(),
    params,
    searchParams,
  ]);
  if (!isUuid(id)) notFound();
  const requestId = typeof query.request === "string" ? query.request : null;
  if (requestId && !isUuid(requestId)) notFound();

  const [[payment], [request]] = await Promise.all([
    db
      .select({
        id: payments.id,
        amount: payments.amount,
        refundedCents: payments.refundedCents,
        status: payments.status,
        token: payments.token,
        networkKey: payments.chain,
        fromAddress: payments.fromAddress,
        toAddress: payments.toAddress,
        createdAt: payments.createdAt,
        product: products.name,
        customerEmail: customers.email,
        customerId: customers.customerId,
      })
      .from(payments)
      .innerJoin(products, eq(products.id, payments.productId))
      .innerJoin(customers, eq(customers.id, payments.customerId))
      .where(and(eq(payments.id, id), orgScope(payments, ctx))),
    requestId
      ? db
          .select({
            id: refundRequests.id,
            amount: refundRequests.amount,
            reason: refundRequests.reason,
          })
          .from(refundRequests)
          .where(
            and(
              eq(refundRequests.id, requestId),
              eq(refundRequests.paymentId, id),
              eq(refundRequests.status, "pending"),
              orgScope(refundRequests, ctx),
            ),
          )
      : [],
  ]);
  if (!payment || (requestId && !request)) notFound();

  const left = payment.amount - payment.refundedCents;
  const token = tokenOf(ctx.livemode, payment.networkKey, payment.token);
  const refused = !hasRole(ctx)
    ? "Only owners and admins of the team can refund."
    : payment.status !== "confirmed"
      ? "Only a confirmed payment can be refunded."
      : payment.amount <= 0
        ? "This payment was free, so there is nothing to refund."
      : left <= 0
        ? "This payment is refunded in full."
        : request && request.amount > left
          ? "The customer asks for more than what is left of this payment."
          : !payment.fromAddress || !payment.toAddress
            ? "This payment has no wallet addresses, so a refund cannot be checked."
            : !token
              ? `This server cannot check a transfer of ${payment.token} on ${payment.networkKey}.`
              : null;

  return (
    <PageShell size="sm">
      <PageHeader
        title={request ? "Approve a refund request" : "Refund a payment"}
        description="You send the refund from your own wallet. Paylix checks the transfer on the network and records it. The platform fee of the payment is not returned."
      />
      {refused || !token || !payment.fromAddress || !payment.toAddress ? (
        <ErrorState title="No refund possible" description={refused ?? undefined} />
      ) : (
        <RefundForm
          // Another job on the same payment starts afresh.
          key={request?.id ?? "payment"}
          payment={{
            id: payment.id,
            amount: payment.amount,
            refundedCents: payment.refundedCents,
            networkKey: payment.networkKey,
            buyer: payment.fromAddress as `0x${string}`,
            merchant: payment.toAddress as `0x${string}`,
            createdAt: payment.createdAt,
            product: payment.product,
            customer: payment.customerEmail ?? payment.customerId,
          }}
          token={token}
          request={request ?? null}
        />
      )}
    </PageShell>
  );
}
