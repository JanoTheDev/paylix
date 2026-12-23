import type { SignatureScheme } from "@paylix/config/networks";

type Address = `0x${string}`;

/** Amounts travel as strings of base units, so no digit is lost. */
export interface CheckoutToken {
  symbol: string;
  /** Also the name in the token's own permit. */
  name: string;
  decimals: number;
  address: Address;
  scheme: Exclude<SignatureScheme, "none">;
  eip712Version: string;
}

export interface CheckoutNetwork {
  key: string;
  name: string;
  chainId: number;
  explorer: string;
  /** What network fees are paid in. */
  gasSymbol: string;
  paymentVault: Address;
  subscriptionManager: Address;
}

export interface CheckoutPrice {
  token: CheckoutToken;
  amount: string;
}

export interface CheckoutProduct {
  name: string;
  description: string | null;
  billingInterval: string | null;
  /** 0 when there is no free trial. */
  trialSeconds: number;
  trialLabel: string | null;
}

export type CheckoutStatus =
  | "active"
  | "viewed"
  | "awaiting_currency"
  | "abandoned"
  | "relaying"
  | "completed"
  | "expired";

/** The part of a checkout that can change while the page is open. */
export interface CheckoutState {
  status: CheckoutStatus;
  amount: string;
  subtotalAmount: string | null;
  discountAmount: string | null;
  taxAmount: string | null;
  taxRateBps: number | null;
  taxLabel: string | null;
  tokenSymbol: string | null;
  merchantWallet: string;
  /** Highest platform fee the buyer signs for. Only the server may set it. */
  maxFeeBps: number | null;
  expiresAt: string;
}

/** Of a paid checkout: also what became of the subscription since. */
export interface CheckoutSubscription {
  status:
    | "active"
    | "paused"
    | "past_due"
    | "cancelled"
    | "expired"
    | "trialing"
    | "trial_conversion_failed";
  trialEndsAt: string | null;
}

export interface Checkout {
  id: string;
  productId: string;
  type: "one_time" | "subscription";
  livemode: boolean;
  quantity: number;
  state: CheckoutState;
  coupon: { duration: string; durationInCycles: number | null } | null;
  /** The coin of a chosen currency; null before the choice. */
  token: CheckoutToken | null;
  product: CheckoutProduct;
  network: CheckoutNetwork | null;
  prices: CheckoutPrice[];
  successUrl: string | null;
  cancelUrl: string | null;
  /** Of a payment that is already on its way. */
  txHash: string | null;
  /** Of a completed checkout, and only for the holder of its link. */
  subscription: CheckoutSubscription | null;
  /**
   * Replaces a subscription the buyer already has. With `startsAt` the new one
   * is charged from then on, without it now; there is no free trial either way.
   */
  change: {
    startsAt: string | null;
    previousProductName: string;
    /** Why the old subscription cannot be replaced; `later` when it can be soon. */
    refused: { message: string; later: boolean } | null;
  } | null;
  /** Set when the bill behind this checkout needs no payment any more. */
  bill: "paid" | "void" | null;
  /** A bill is paid to the cent, so it takes no discount code. */
  takesCoupon: boolean;
  fields: BuyerField[];
  /** What the buyer entered before; only for the holder of the checkout link. */
  buyer: BuyerDetails;
}

export type BuyerField = "firstName" | "lastName" | "email" | "phone" | "country" | "taxId";
export type BuyerDetails = Record<BuyerField, string>;
