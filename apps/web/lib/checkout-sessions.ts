import { randomUUID } from "node:crypto";
import {
  getToken,
  isTokenUsable,
  NETWORKS,
  type NetworkKey,
  resolveTokenAddress,
} from "@paylix/config/networks";
import {
  type CheckoutSession,
  checkoutSessions,
  coupons,
  merchantProfiles,
  type Product,
  type ProductPrice,
  paymentRequests,
  productPrices,
  products,
} from "@paylix/db/schema";
import { and, asc, eq } from "drizzle-orm";
import { keccak256, stringToBytes } from "viem";
import {
  isUnavailableNetwork,
  UNAVAILABLE_NETWORK_MESSAGE,
} from "@/app/_lib/utxo-payments";
import { getPlatformFeeBps } from "@/app/api/_shared/platform-fee";
import { baseUnitsPerCentFor } from "@/app/api/_shared/token-scale";
import { isTokenAccepted } from "./accepted-tokens";
import { areContractsCurrent } from "./contract-version";
import { validateCoupon } from "./coupon-math";
import { db } from "./db";
import {
  isServedNetwork,
  resolveDeploymentForMode,
  type WebDeployment,
} from "./deployment";
import { isHttpUrl } from "./http-url";
import { isPaymentLinkActive, MAX_INT32, paymentLinkHasRoom } from "./payment-links";
import { PayoutWalletError, resolvePayoutWallet } from "./payout-wallets";
import { safeMessage } from "./relayer";
import { type PriceCoupon, priceSession, type SessionPrice } from "./session-price";

export interface CheckoutFailure {
  ok: false;
  code: string;
  /** Safe to show to whoever asked. */
  message: string;
  status: number;
}

export function failure(code: string, message: string, status = 400): CheckoutFailure {
  return { ok: false, code, message, status };
}

export interface CreateCheckoutSessionInput {
  organizationId: string;
  livemode: boolean;
  productId: string;
  /**
   * A fixed currency, "first" for the product's oldest payable price, or null
   * to let the buyer choose.
   */
  currency: Currency | "first" | null;
  ttlMs: number;
  type?: "one_time" | "subscription";
  customerId?: string | null;
  quantity?: number;
  successUrl?: string | null;
  cancelUrl?: string | null;
  metadata?: Record<string, string>;
  /** Used only while it is still valid; otherwise the full price applies. */
  couponId?: string | null;
  buyer?: { country: string | null; taxId: string | null };
  /** Whom the merchant billed; the buyer can still change it. */
  contact?: { firstName: string | null; lastName: string | null; email: string | null };
  paymentLinkId?: string | null;
  paymentRequestId?: string | null;
  restartedFrom?: string | null;
  /** The subscription this one takes over from; see lib/subscription-change.ts. */
  replacesSubscriptionId?: string | null;
}

export type CreateCheckoutSessionResult =
  | { ok: true; session: CheckoutSession; url: string; product: Product }
  | CheckoutFailure;

/** The link for the buyer. Its key lets them change the session. */
export function checkoutUrl(session: { id: string; clientSecret: string }): string {
  const base = process.env.BETTER_AUTH_URL || "http://localhost:3000";
  return `${base}${checkoutPath(session)}`;
}

export function checkoutPath(session: { id: string; clientSecret: string }): string {
  return `/checkout/${session.id}?key=${session.clientSecret}`;
}

/** What the indexer finds in the payment event. */
export function customerIdHash(sessionId: string): string {
  return keccak256(stringToBytes(sessionId));
}

function contractFor(type: string, deployment: WebDeployment): `0x${string}` {
  return type === "subscription"
    ? deployment.subscriptionManager
    : deployment.paymentVault;
}

/** The customer index of the database takes about 2,700 bytes. */
const MAX_CUSTOMER_ID = 500;

/** A longer one could be sold to, but the payment could never be recorded. */
export function checkCustomerId(customerId: string | null | undefined): CheckoutFailure | null {
  return customerId && customerId.length > MAX_CUSTOMER_ID
    ? failure("validation_failed", `customerId must be ${MAX_CUSTOMER_ID} characters or fewer`)
    : null;
}

type PricedProduct = Pick<
  Product,
  "id" | "type" | "livemode" | "trialDays" | "trialMinutes"
>;

function hasTrial(product: PricedProduct): boolean {
  return (
    product.type === "subscription" &&
    ((product.trialMinutes ?? 0) > 0 || (product.trialDays ?? 0) > 0)
  );
}

/**
 * The prices a buyer can really pay: on the network this server has contracts
 * on, in a token the contract accepts, that works for this kind of product.
 * Throws when the chain cannot be read.
 */
export async function listPayablePrices(
  product: PricedProduct,
  deployment: WebDeployment,
): Promise<ProductPrice[]> {
  const rows = await db
    .select()
    .from(productPrices)
    .where(
      and(
        eq(productPrices.productId, product.id),
        eq(productPrices.livemode, product.livemode),
        eq(productPrices.networkKey, deployment.networkKey),
        eq(productPrices.isActive, true),
      ),
    )
    .orderBy(asc(productPrices.createdAt), asc(productPrices.id));

  const payable = await Promise.all(
    rows.map(async (row) => {
      let address: `0x${string}`;
      try {
        const token = getToken(row.networkKey as NetworkKey, row.tokenSymbol);
        if (!isTokenUsable(token, product.type)) return false;
        // The stored signature that starts a trial's first charge is EIP-2612.
        if (hasTrial(product) && token.signatureScheme !== "eip2612") return false;
        address = resolveTokenAddress(token);
      } catch {
        return false; // unknown here, or its address is not configured
      }
      return isTokenAccepted({
        contractAddress: contractFor(product.type, deployment),
        token: address,
        chain: deployment.chain,
        rpcUrl: deployment.rpcUrl,
      });
    }),
  );
  return rows.filter((_, i) => payable[i]);
}

/** Everything a session takes from the network at the moment of the quote. */
interface Quote {
  prices: ProductPrice[];
  merchantWallet: `0x${string}`;
  maxFeeBps: number;
}

/**
 * Reads payable prices, payout wallet and platform fee. The fee is stored on
 * the session as the ceiling the buyer signs, so a later raise cannot reach
 * someone who has already been shown a price.
 */
async function quoteProduct(
  product: PricedProduct & { organizationId: string },
): Promise<{ ok: true; quote: Quote } | CheckoutFailure> {
  let deployment: WebDeployment;
  try {
    deployment = resolveDeploymentForMode(product.livemode);
  } catch (err) {
    console.error("[checkout] no deployment for this mode:", safeMessage(err));
    return failure(
      "network_unavailable",
      `This server does not take ${product.livemode ? "live" : "test"} payments.`,
      409,
    );
  }

  let merchantWallet: `0x${string}`;
  try {
    merchantWallet = await resolvePayoutWallet({
      organizationId: product.organizationId,
      networkKey: deployment.networkKey,
    });
  } catch (err) {
    if (err instanceof PayoutWalletError) {
      return failure("payout_wallet_error", err.message);
    }
    throw err;
  }

  try {
    const [current, prices, fee] = await Promise.all([
      areContractsCurrent(deployment),
      listPayablePrices(product, deployment),
      getPlatformFeeBps({
        contractAddress: contractFor(product.type, deployment),
        chain: deployment.chain,
        chainId: deployment.chainId,
        rpcUrl: deployment.rpcUrl,
      }),
    ]);
    if (!current) {
      return failure(
        "contracts_outdated",
        "Payments are not possible right now. Please contact the shop.",
        503,
      );
    }
    return { ok: true, quote: { prices, merchantWallet, maxFeeBps: Number(fee) } };
  } catch (err) {
    console.error("[checkout] could not read the contract:", safeMessage(err));
    return failure(
      "fee_unavailable",
      "Could not read the current platform fee. Try again shortly.",
      503,
    );
  }
}

type Currency = { networkKey: string; tokenSymbol: string };

/** Why a network can never be paid on here, or null. Needs no chain. */
function refuseNetwork(networkKey: string, livemode: boolean): CheckoutFailure | null {
  if (isUnavailableNetwork(networkKey)) {
    return failure("network_unavailable", UNAVAILABLE_NETWORK_MESSAGE, 409);
  }
  if (!(networkKey in NETWORKS)) {
    return failure("invalid_network_key", `Unknown network "${networkKey}"`);
  }
  if (!isServedNetwork(networkKey, livemode)) {
    return failure(
      "network_unavailable",
      "This server does not take payments on that network.",
      409,
    );
  }
  return null;
}

/**
 * Quotes a product, in one currency when one is given, and refuses when the
 * result could not be paid.
 */
export async function quoteCurrency(
  product: PricedProduct & { organizationId: string },
  currency: Currency | "first" | null,
): Promise<{ ok: true; quote: Quote; price: ProductPrice | null } | CheckoutFailure> {
  if (currency && currency !== "first") {
    const refused = refuseNetwork(currency.networkKey, product.livemode);
    if (refused) return refused;
  }
  const quoted = await quoteProduct(product);
  if (!quoted.ok) return quoted;
  const { prices } = quoted.quote;
  if (prices.length === 0) {
    return failure(
      "no_active_prices",
      "Product has no active price that this server can take payments in",
    );
  }
  if (currency === null) return { ...quoted, price: null };
  if (currency === "first") return { ...quoted, price: prices[0] };

  const price = prices.find((p) => p.tokenSymbol === currency.tokenSymbol);
  if (!price) {
    return failure(
      "price_not_available",
      `This product cannot be paid with ${currency.tokenSymbol} on ${currency.networkKey}`,
    );
  }
  return { ...quoted, price };
}

async function loadProduct(input: {
  organizationId: string;
  livemode: boolean;
  productId: string;
  allowInternal?: boolean;
  replacesSubscriptionId?: string | null;
}): Promise<{ ok: true; product: Product } | CheckoutFailure> {
  const [product] = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.id, input.productId),
        eq(products.organizationId, input.organizationId),
        eq(products.livemode, input.livemode),
      ),
    );
  if (!product || (product.isInternal && !input.allowInternal)) {
    return failure("not_found", "Product not found", 404);
  }
  // Who has the plan may sign it again after it is no longer sold;
  // lib/subscription-change.ts refuses other products.
  if (!product.isActive && !input.replacesSubscriptionId) {
    return failure("product_inactive", "Product is inactive");
  }
  return { ok: true, product };
}

/** Could a payment link with this product and currency be paid today? */
export async function checkLinkTarget(input: {
  organizationId: string;
  livemode: boolean;
  productId: string;
  currency: Currency | null;
}): Promise<{ ok: true } | CheckoutFailure> {
  const loaded = await loadProduct(input);
  if (!loaded.ok) return loaded;
  const quoted = await quoteCurrency(loaded.product, input.currency);
  return quoted.ok ? { ok: true } : quoted;
}

type SessionCoupon = PriceCoupon & { id: string };

/** Can the coupon be used for this checkout in this currency? */
export function couponFits(
  coupon: PriceCoupon & { duration: string },
  checkout: {
    type: string;
    networkKey: string;
    tokenSymbol: string;
    replacesSubscriptionId?: string | null;
  },
): boolean {
  const token = getToken(checkout.networkKey as NetworkKey, checkout.tokenSymbol);
  // Fixed coupons are in dollars and cents, so the token must be worth a dollar.
  if (coupon.type === "fixed" && !token.isStable) return false;
  if (checkout.type !== "subscription" || coupon.duration === "forever") return true;
  // The contract takes a discount on the first charges with an EIP-2612 token
  // only. A change of plan or wallet would give the same discount once more.
  return token.signatureScheme === "eip2612" && !checkout.replacesSubscriptionId;
}

/** Pass the open transaction when inside one; a second connection could starve. */
type Reader = Pick<typeof db, "select">;

/** A stored coupon that is active, in date and not used up. */
export async function loadUsableCoupon(
  where: { id: string } | { code: string },
  scope: { organizationId: string; livemode: boolean },
  reader: Reader = db,
) {
  const [coupon] = await reader
    .select()
    .from(coupons)
    .where(
      and(
        "id" in where ? eq(coupons.id, where.id) : eq(coupons.code, where.code),
        eq(coupons.organizationId, scope.organizationId),
        eq(coupons.livemode, scope.livemode),
      ),
    )
    .limit(1);
  if (!coupon || !validateCoupon(coupon, new Date()).ok) return null;
  return coupon;
}

/** Runs the price rule with the tax settings of the product and the team. */
export async function priceFor(args: {
  product: Pick<
    Product,
    "organizationId" | "taxRateBps" | "taxLabel" | "reverseChargeEligible"
  >;
  networkKey: string;
  tokenSymbol: string;
  subtotal: bigint;
  coupon: PriceCoupon | null;
  buyer: { country: string | null; taxId: string | null };
  reader?: Reader;
}): Promise<{ ok: true; price: SessionPrice } | CheckoutFailure> {
  const { product, networkKey, tokenSymbol, subtotal, coupon, buyer } = args;
  const unitsPerCent = baseUnitsPerCentFor(networkKey, tokenSymbol);
  if (unitsPerCent === null) {
    return failure("invalid_currency", "This token cannot be priced.", 409);
  }

  let merchantCountry: string | null = null;
  if (product.reverseChargeEligible && buyer.taxId) {
    const [profile] = await (args.reader ?? db)
      .select({ country: merchantProfiles.country })
      .from(merchantProfiles)
      .where(eq(merchantProfiles.organizationId, product.organizationId));
    merchantCountry = profile?.country ?? null;
  }

  const price = priceSession({
    subtotal,
    unitsPerCent,
    coupon,
    tax: {
      rateBps: product.taxRateBps,
      label: product.taxLabel,
      reverseChargeEligible: product.reverseChargeEligible,
      merchantCountry,
    },
    buyer,
  });
  if (price.amount <= 0n) {
    return failure(
      "zero_amount",
      "The total would be zero, and free orders are not supported.",
      409,
    );
  }
  return { ok: true, price };
}

function checkQuantity(product: Product, quantity: number): CheckoutFailure | null {
  if (quantity > 1 && !product.allowQuantity) {
    return failure(
      "quantity_not_allowed",
      "This product does not accept a quantity > 1",
    );
  }
  if (product.allowQuantity && quantity < product.minQuantity) {
    return failure("quantity_below_min", `Minimum quantity is ${product.minQuantity}`);
  }
  const max = product.maxQuantity ?? MAX_INT32;
  if (quantity > max) {
    return failure("quantity_above_max", `Maximum quantity is ${max}`);
  }
  return null;
}

/**
 * The only way a checkout session is made. It refuses to create one that could
 * not be paid: every session has a real payout wallet, a fee ceiling, and at
 * least one price on a network this server serves.
 */
export async function createCheckoutSession(
  input: CreateCheckoutSessionInput,
): Promise<CreateCheckoutSessionResult> {
  const { organizationId, livemode } = input;
  for (const url of [input.successUrl, input.cancelUrl]) {
    if (url && !isHttpUrl(url)) {
      return failure("validation_failed", "Redirect URLs must start with http:// or https://");
    }
  }

  const badCustomer = checkCustomerId(input.customerId);
  if (badCustomer) return badCustomer;

  const loaded = await loadProduct({ ...input, allowInternal: !!input.paymentRequestId });
  if (!loaded.ok) return loaded;
  const { product } = loaded;
  if (input.type && input.type !== product.type) {
    return failure(
      "type_mismatch",
      `This product is ${product.type === "subscription" ? "a subscription" : "a one-time product"}, not "${input.type}"`,
    );
  }
  const quantity = input.quantity ?? (product.allowQuantity ? product.minQuantity : 1);
  const badQuantity = checkQuantity(product, quantity);
  if (badQuantity) return badQuantity;

  if (input.paymentLinkId && !(await isPaymentLinkActive(input.paymentLinkId))) {
    return failure("not_found", "This payment link is no longer available.", 404);
  }
  if (input.paymentLinkId && !(await paymentLinkHasRoom(input.paymentLinkId))) {
    return failure("link_exhausted", "This payment link has reached its limit.", 409);
  }
  if (input.paymentRequestId) {
    const [bill] = await db
      .select({ status: paymentRequests.status })
      .from(paymentRequests)
      .where(eq(paymentRequests.id, input.paymentRequestId));
    if (bill?.status !== "open") {
      return failure("invalid_state", "This payment request is no longer open.", 409);
    }
  }

  const quoted = await quoteCurrency(product, input.currency);
  if (!quoted.ok) return quoted;
  const { merchantWallet, maxFeeBps } = quoted.quote;
  const locked = quoted.price;

  const buyer = input.buyer ?? { country: null, taxId: null };
  let coupon: SessionCoupon | null = null;
  let money: Partial<SessionPrice> & { amount: bigint } = { amount: 0n };
  if (locked) {
    const { networkKey, tokenSymbol } = locked;
    // A bill is paid as it was sent; the relay refuses any other amount.
    if (input.couponId && !input.paymentRequestId) {
      const usable = await loadUsableCoupon(
        { id: input.couponId },
        { organizationId, livemode },
      );
      if (
        usable &&
        couponFits(usable, {
          type: product.type,
          networkKey,
          tokenSymbol,
          replacesSubscriptionId: input.replacesSubscriptionId,
        })
      ) {
        coupon = usable;
      }
    }
    const priceWith = (applied: SessionCoupon | null) =>
      priceFor({
        product,
        networkKey,
        tokenSymbol,
        subtotal: locked.amount * BigInt(quantity),
        coupon: applied,
        buyer,
      });
    let priced = await priceWith(coupon);
    // The coupon may be worth the whole price by now, and nothing can be free.
    if (!priced.ok && coupon && priced.code === "zero_amount") {
      coupon = null;
      priced = await priceWith(null);
    }
    if (!priced.ok) return priced;
    money = priced.price;
  }

  const id = randomUUID();
  const taxed = (product.taxRateBps ?? 0) > 0;
  const [session] = await db
    .insert(checkoutSessions)
    .values({
      id,
      customerIdHash: customerIdHash(id),
      organizationId,
      livemode,
      productId: product.id,
      type: product.type,
      customerId: input.customerId || null,
      merchantWallet,
      maxFeeBps,
      networkKey: locked?.networkKey ?? null,
      tokenSymbol: locked?.tokenSymbol ?? null,
      status: locked ? "active" : "awaiting_currency",
      quantity,
      ...money,
      appliedCouponId: coupon?.id ?? null,
      collectCountry: taxed,
      collectTaxId: taxed && product.reverseChargeEligible,
      buyerCountry: buyer.country,
      buyerTaxId: buyer.taxId,
      buyerFirstName: input.contact?.firstName ?? null,
      buyerLastName: input.contact?.lastName ?? null,
      buyerEmail: input.contact?.email ?? null,
      successUrl: input.successUrl ?? null,
      cancelUrl: input.cancelUrl ?? null,
      metadata: input.metadata ?? {},
      paymentLinkId: input.paymentLinkId ?? null,
      paymentRequestId: input.paymentRequestId ?? null,
      restartedFrom: input.restartedFrom ?? null,
      replacesSubscriptionId: input.replacesSubscriptionId ?? null,
      expiresAt: new Date(Date.now() + input.ttlMs),
    })
    .returning();

  return { ok: true, session, url: checkoutUrl(session), product };
}
