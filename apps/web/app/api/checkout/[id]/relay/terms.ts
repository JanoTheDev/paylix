import { getAddress, type Hex, recoverTypedDataAddress } from "viem";
import type { CheckoutSession } from "@paylix/db/schema";
import {
  getToken,
  resolveTokenAddress,
  type NetworkKey,
  type SignatureScheme,
} from "@paylix/config/networks";
import { intervalToSeconds } from "@/lib/billing-intervals";
import type { WebDeployment } from "@/lib/deployment";
import {
  discountedSubscriptionIntent,
  isCanonicalSignature,
  packIntentSignature,
  paymentIntent,
  sessionHashes,
  sessionIntentNonce,
  subscriptionIntent,
  subscriptionTerms,
  type SubscriptionDiscount,
} from "@/lib/typed-data";
import { MAX_PLATFORM_FEE_BPS } from "../../../_shared/platform-fee";
import { badSignature, RelayError } from "./errors";
import type { ValidatedRelayInput } from "./validation";

type Address = `0x${string}`;

export interface ProductTerms {
  billingInterval: string | null;
  trialDays: number | null;
  trialMinutes: number | null;
  coupon: { duration: string; durationInCycles: number | null } | null;
}

/** Everything the contract is told, from the session and never from the request. */
export interface Terms {
  isSubscription: boolean;
  scheme: Exclude<SignatureScheme, "none">;
  token: Address;
  contract: Address;
  merchant: Address;
  /** The price per charge. */
  amount: bigint;
  discount: SubscriptionDiscount | null;
  interval: bigint;
  productId: Hex;
  customerId: Hex;
  maxFeeBps: bigint;
  nonce: bigint;
}

const invalid = (message: string) => new RelayError("invalid_body", message, 400);
const unsupported = (message: string) => new RelayError("scheme_not_supported", message, 400);

/** Reads the terms of a checkout, or says why it cannot be paid as it stands. */
export function termsOf(
  session: CheckoutSession,
  product: ProductTerms,
  input: ValidatedRelayInput,
  deployment: WebDeployment,
  trial: boolean,
): Terms {
  if (!session.networkKey || !session.tokenSymbol) {
    throw new RelayError(
      "currency_not_selected",
      "Buyer must pick a currency before paying this session.",
      409,
    );
  }
  if (input.networkKey !== session.networkKey) {
    throw invalid("networkKey does not match the session");
  }
  if (input.tokenSymbol !== session.tokenSymbol) {
    throw invalid("tokenSymbol does not match the session");
  }
  if (session.networkKey !== deployment.networkKey) {
    throw new RelayError("network_unavailable", "This server does not offer this network.", 409);
  }
  if (!/^0x[0-9a-f]{40}$/i.test(session.merchantWallet) || /^0x0+$/.test(session.merchantWallet)) {
    throw new RelayError("payout_wallet_error", "The seller has no wallet for this network.", 409);
  }
  if (session.collectCountry && !session.buyerCountry) {
    throw new RelayError("country_required", "Pick your country first.", 409);
  }

  const token = getToken(session.networkKey as NetworkKey, session.tokenSymbol);
  const scheme = token.signatureScheme;
  const isSubscription = session.type === "subscription";
  if (scheme === "none") {
    throw unsupported(
      `Token ${session.tokenSymbol} on ${session.networkKey} has no gasless path configured.`,
    );
  }
  if (scheme === "dai-permit" && isSubscription) {
    throw unsupported("This token cannot pay for a subscription.");
  }
  if (trial && scheme !== "eip2612") {
    throw unsupported(`Free trials are not possible with ${session.tokenSymbol}.`);
  }
  requirePayload(scheme, isSubscription, input);

  // Fixed when the price was quoted, and part of what the buyer signed. A fee
  // read now could differ from it.
  const { maxFeeBps } = session;
  if (maxFeeBps === null) {
    throw new RelayError(
      "fee_ceiling_missing",
      "This checkout can no longer be paid. Start a new checkout.",
      409,
    );
  }
  if (maxFeeBps < 0 || BigInt(maxFeeBps) > MAX_PLATFORM_FEE_BPS) {
    throw new RelayError("fee_ceiling_invalid", "Invalid fee ceiling on this session.", 409);
  }

  const interval = isSubscription ? intervalToSeconds(product.billingInterval) : 0;
  if (isSubscription && interval <= 0) {
    throw new RelayError("invalid_interval", "Product has no valid billing interval", 400);
  }
  const { amount, discount } = subscriptionTerms(
    session,
    isSubscription ? product.coupon : null,
  );
  if (discount && scheme !== "eip2612") {
    throw unsupported(
      "This coupon cannot be used for a subscription in this token. Pick another token or remove it.",
    );
  }

  return {
    isSubscription,
    scheme,
    token: resolveTokenAddress(token),
    contract: isSubscription ? deployment.subscriptionManager : deployment.paymentVault,
    // Older rows may hold it in any letter case, which signing refuses.
    merchant: getAddress(session.merchantWallet),
    amount,
    discount: discount && discount.amount > 0n ? discount : null,
    interval: BigInt(interval),
    ...sessionHashes(session),
    maxFeeBps: BigInt(maxFeeBps),
    nonce: sessionIntentNonce(session.id),
  };
}

/** The request has to carry the approval that fits the token. */
function requirePayload(
  scheme: Terms["scheme"],
  isSubscription: boolean,
  input: ValidatedRelayInput,
): void {
  if (scheme === "eip2612" && input.permitValue === null) {
    throw invalid("This token needs v, r, s and permitValue.");
  }
  if (scheme === "dai-permit" && !input.daiPermit) {
    throw invalid("This token needs daiPermit.");
  }
  if (scheme === "permit2" && isSubscription && !input.permit2Allowance) {
    throw invalid("A subscription in this token needs permit2Allowance.");
  }
  if (scheme === "permit2" && !isSubscription && !input.permit2Signature) {
    throw invalid("This token needs permit2Nonce and permit2Signature.");
  }
}

/** What the first charge takes from the buyer's wallet. */
export function firstCharge(terms: Terms): bigint {
  return terms.amount - (terms.discount?.amount ?? 0n);
}

/**
 * Checks that the buyer signed exactly these terms, and answers the signature
 * the way the contract takes it. The contracts recover the signer from the
 * signature, so wallets that are contracts themselves cannot sign.
 */
export async function verifyIntent(
  terms: Terms,
  input: ValidatedRelayInput,
  chainId: number,
): Promise<Hex> {
  const fields = {
    chainId,
    contract: terms.contract,
    buyer: input.buyer,
    token: terms.token,
    merchant: terms.merchant,
    amount: terms.amount,
    productId: terms.productId,
    customerId: terms.customerId,
    maxFeeBps: terms.maxFeeBps,
    nonce: terms.nonce,
    deadline: input.deadline,
  };
  const signature = input.intentSignature;
  let signer: Address;
  try {
    if (!isCanonicalSignature(signature)) throw new Error("not canonical");
    if (!terms.isSubscription) {
      signer = await recoverTypedDataAddress({
        ...paymentIntent({ ...fields, settlement: terms.scheme }),
        signature,
      });
    } else {
      const args = {
        ...fields,
        settlement: terms.scheme as "eip2612" | "permit2",
        interval: terms.interval,
        permitValue: input.permitValue ?? input.permit2Allowance?.amount ?? 0n,
      };
      signer = terms.discount
        ? await recoverTypedDataAddress({
            ...discountedSubscriptionIntent({ ...args, discount: terms.discount }),
            signature,
          })
        : await recoverTypedDataAddress({ ...subscriptionIntent(args), signature });
    }
  } catch {
    throw badSignature();
  }
  if (signer !== input.buyer) throw badSignature();
  return packIntentSignature(signature, terms.nonce);
}
