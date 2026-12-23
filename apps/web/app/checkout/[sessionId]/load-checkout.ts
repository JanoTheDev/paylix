import { cache } from "react";
import { eq } from "drizzle-orm";
import {
  checkoutSessions,
  coupons,
  paymentRequests,
  products,
  subscriptions,
} from "@paylix/db/schema";
import { getToken, resolveTokenAddress, type NetworkKey } from "@paylix/config/networks";
import { hasExpired, subscriptionState } from "@/app/api/checkout/[id]/edit-session";
import { trialSeconds } from "@/app/api/checkout/[id]/relay/trial";
import { isUuid } from "@/app/api/_shared/pagination";
import { isUnavailableNetwork } from "@/app/_lib/utxo-payments";
import { listPayablePrices } from "@/lib/checkout-sessions";
import { db } from "@/lib/db";
import { isServedNetwork, resolveDeploymentForMode, type WebDeployment } from "@/lib/deployment";
import { formatTrialDuration } from "@/lib/format-trial";
import { isHttpUrl } from "@/lib/http-url";
import { loadChange } from "@/lib/subscription-change";
import type { BuyerField, Checkout, CheckoutToken } from "./types";

/** Shared by the page and its title, so the database is asked once. */
export const findCheckout = cache(async (id: string) => {
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({
      session: checkoutSessions,
      product: products,
      coupon: { duration: coupons.duration, durationInCycles: coupons.durationInCycles },
      subscription: {
        status: subscriptions.status,
        trialEndsAt: subscriptions.trialEndsAt,
        cancelRequestedAt: subscriptions.cancelRequestedAt,
      },
      bill: paymentRequests.status,
    })
    .from(checkoutSessions)
    .innerJoin(products, eq(checkoutSessions.productId, products.id))
    .leftJoin(coupons, eq(coupons.id, checkoutSessions.appliedCouponId))
    .leftJoin(subscriptions, eq(subscriptions.id, checkoutSessions.subscriptionId))
    .leftJoin(paymentRequests, eq(paymentRequests.id, checkoutSessions.paymentRequestId))
    .where(eq(checkoutSessions.id, id));
  return row ?? null;
});

type Row = NonNullable<Awaited<ReturnType<typeof findCheckout>>>;

/** Null for a coin this server cannot take: unknown here, or without an address. */
function describeToken(networkKey: string, symbol: string): CheckoutToken | null {
  try {
    const token = getToken(networkKey as NetworkKey, symbol);
    if (token.signatureScheme === "none") return null;
    return {
      symbol,
      name: token.name,
      decimals: token.decimals,
      address: resolveTokenAddress(token),
      scheme: token.signatureScheme,
      eip712Version: token.eip712Version,
    };
  } catch {
    return null;
  }
}

function deploymentOf(row: Row): WebDeployment | null {
  try {
    return resolveDeploymentForMode(row.session.livemode);
  } catch (err) {
    console.error("[checkout] no deployment for this mode:", err);
    return null;
  }
}

/** The signature of any other coin has run out before a later first payment. */
const canWait = (token: CheckoutToken) => token.scheme === "eip2612";

async function pricesOf(
  row: Row,
  deployment: WebDeployment,
  mustWait: boolean,
): Promise<Checkout["prices"]> {
  try {
    const prices = await listPayablePrices(row.product, deployment);
    return prices.flatMap((price) => {
      const token = describeToken(price.networkKey, price.tokenSymbol);
      return token && (!mustWait || canWait(token))
        ? [{ token, amount: (price.amount * BigInt(row.session.quantity)).toString() }]
        : [];
    });
  } catch (err) {
    // A checkout with a fixed currency can be paid without the list.
    if (!row.session.networkKey) throw err;
    console.error("[checkout] could not list the prices:", err);
    return [];
  }
}

/** A plan or wallet change goes on with what the buyer had, so it has no trial. */
const offeredTrial = ({ session, product }: Pick<Row, "session" | "product">): number =>
  session.type === "subscription" && !session.replacesSubscriptionId ? trialSeconds(product) : 0;

async function changeOf(
  { session }: Row,
  token: CheckoutToken | null,
): Promise<Checkout["change"]> {
  if (!session.replacesSubscriptionId) return null;
  const [change, [previous]] = await Promise.all([
    loadChange(session),
    db
      .select({ name: products.name })
      .from(subscriptions)
      .innerJoin(products, eq(products.id, subscriptions.productId))
      .where(eq(subscriptions.id, session.replacesSubscriptionId)),
  ]);
  const startsAt = (change?.ok && change.startsAt?.toISOString()) || null;
  let refused: NonNullable<Checkout["change"]>["refused"] = null;
  if (change && !change.ok) {
    refused = { message: change.message, later: change.code === "invalid_state" };
  } else if (startsAt && token && !canWait(token)) {
    refused = {
      message: `A subscription in ${token.symbol} cannot be changed while it runs. Cancel it at the end of the period and subscribe again.`,
      later: false,
    };
  }
  return { startsAt, previousProductName: previous?.name ?? "", refused };
}

const ALL_FIELDS: BuyerField[] = ["firstName", "lastName", "email", "phone"];

function fieldsOf({ session, product }: Row): BuyerField[] {
  const wanted = product.checkoutFields ?? {};
  const needsEmail = offeredTrial({ session, product }) > 0;
  return [
    ...ALL_FIELDS.filter(
      (f) => wanted[f as keyof typeof wanted] || (f === "email" && needsEmail),
    ),
    ...(session.collectCountry ? (["country"] as const) : []),
    ...(session.collectTaxId ? (["taxId"] as const) : []),
  ];
}

const webUrl = (url: string | null) => (url && isHttpUrl(url) ? url : null);

/**
 * Everything the page shows. Names each value it hands over: the row also holds
 * the key of the link and what the merchant attached for itself.
 * Answers null when this server cannot take the payment.
 */
export async function describeCheckout(row: Row, key: string | undefined): Promise<Checkout | null> {
  const { session, product, coupon, subscription } = row;
  const bill =
    row.bill !== "open" && !["relaying", "completed"].includes(session.status) ? row.bill : null;
  const expired = hasExpired(session) || bill !== null;
  // A payment on its way goes on, whatever this server takes now.
  const open = !expired && !["relaying", "completed"].includes(session.status);
  const deployment = deploymentOf(row);
  const token =
    session.networkKey && session.tokenSymbol
      ? describeToken(session.networkKey, session.tokenSymbol)
      : null;

  const { networkKey } = session;
  const payable =
    deployment !== null &&
    (!networkKey ||
      (token !== null &&
        !isUnavailableNetwork(networkKey) &&
        isServedNetwork(networkKey, session.livemode)));
  if (open && !payable) return null;

  const mine = key === session.clientSecret;
  // The link of a bill gets forwarded, and the page shows no contact details for it.
  const contact = mine && !session.paymentRequestId;
  const change = await changeOf(row, token);
  return {
    id: session.id,
    productId: session.productId,
    type: session.type as Checkout["type"],
    livemode: session.livemode,
    quantity: session.quantity,
    state: {
      status: expired ? "expired" : session.status,
      amount: session.amount.toString(),
      subtotalAmount: session.subtotalAmount?.toString() ?? null,
      discountAmount: session.discountAmount?.toString() ?? null,
      taxAmount: session.taxAmount?.toString() ?? null,
      taxRateBps: session.taxRateBps,
      taxLabel: session.taxLabel,
      tokenSymbol: session.tokenSymbol,
      merchantWallet: session.merchantWallet,
      maxFeeBps: session.maxFeeBps,
      expiresAt: session.expiresAt.toISOString(),
    },
    coupon,
    token,
    product: {
      name: product.name,
      description: product.description,
      billingInterval: product.billingInterval,
      trialSeconds: offeredTrial(row),
      trialLabel: formatTrialDuration(product.trialDays, product.trialMinutes),
    },
    // Once paid, only the network of the payment can show its transaction.
    network:
      deployment && (!networkKey || networkKey === deployment.networkKey)
        ? {
            key: deployment.networkKey,
            name: deployment.network.chainName,
            chainId: deployment.chainId,
            explorer: deployment.network.blockExplorer,
            gasSymbol: deployment.chain.nativeCurrency.symbol,
            paymentVault: deployment.paymentVault,
            subscriptionManager: deployment.subscriptionManager,
          }
        : null,
    prices: open && deployment ? await pricesOf(row, deployment, !!change?.startsAt) : [],
    successUrl: webUrl(session.successUrl),
    cancelUrl: webUrl(session.cancelUrl),
    txHash: session.relayTxHash,
    subscription: mine ? subscriptionState(subscription) : null,
    change,
    bill,
    takesCoupon: !session.paymentRequestId,
    fields: fieldsOf(row),
    buyer: {
      firstName: (contact && session.buyerFirstName) || "",
      lastName: (contact && session.buyerLastName) || "",
      email: (contact && session.buyerEmail) || "",
      phone: (contact && session.buyerPhone) || "",
      country: (mine && session.buyerCountry) || "",
      taxId: (contact && session.buyerTaxId) || "",
    },
  };
}
