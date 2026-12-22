import { erc20Abi, type Hex, type PublicClient } from "viem";
import { intervalToSeconds } from "@/lib/billing-intervals";
import { ERC20_PERMIT_ABI, PERMIT2_ALLOWANCE_ABI } from "@/lib/contracts";
import {
  daiPermit,
  discountedSubscriptionIntent,
  eip2612Permit,
  PERMIT2_ADDRESS,
  paymentDeadline,
  paymentIntent,
  permit2Allowance,
  permit2Transfer,
  sessionHashes,
  sessionIntentNonce,
  splitSignature,
  SUBSCRIPTION_PERIODS,
  subscriptionAllowance,
  subscriptionIntent,
  trialDeadline,
} from "@/lib/typed-data";
import { termsOf } from "./order-summary";
import type { Checkout, CheckoutNetwork, CheckoutToken } from "./types";

type Address = `0x${string}`;

/** Text that may be shown to the buyer as it is. */
export class CheckoutError extends Error {}

/** A checkout with a chosen coin on a network this server serves. */
export type PayableCheckout = Checkout & { token: CheckoutToken; network: CheckoutNetwork };

const FIVE_YEARS = 5 * 365 * 24 * 60 * 60;

/** What the chain knows about the buyer's wallet and this coin. */
export interface WalletReads {
  balance: bigint;
  /** Counter in the token's own permit; 0 for coins that use Permit2. */
  permitNonce: bigint;
  /** What the wallet's running subscriptions may still take. */
  allowance: bigint;
  /** How much of this coin Permit2 may move; null for coins that do not use it. */
  permit2Approval: bigint | null;
  /** Permit2's own counter for this coin and contract. */
  permit2Nonce: number;
}

const contractOf = ({ type, network }: PayableCheckout) =>
  type === "subscription" ? network.subscriptionManager : network.paymentVault;

/** Everything signing needs, asked at once while the buyer still reads. */
export async function readWallet(
  client: Pick<PublicClient, "readContract">,
  checkout: PayableCheckout,
  buyer: Address,
  now: Date,
): Promise<WalletReads> {
  const { token, type } = checkout;
  const spender = contractOf(checkout);
  const erc20 = { address: token.address, abi: erc20Abi } as const;
  const usesPermit2 = token.scheme === "permit2";
  const isSubscription = type === "subscription";

  const [balance, permitNonce, allowance, permit2Approval, permit2] = await Promise.all([
    client.readContract({ ...erc20, functionName: "balanceOf", args: [buyer] }),
    usesPermit2
      ? 0n
      : client.readContract({
          address: token.address,
          abi: ERC20_PERMIT_ABI,
          functionName: "nonces",
          args: [buyer],
        }),
    isSubscription && !usesPermit2
      ? client.readContract({ ...erc20, functionName: "allowance", args: [buyer, spender] })
      : 0n,
    usesPermit2
      ? client.readContract({
          ...erc20,
          functionName: "allowance",
          args: [buyer, PERMIT2_ADDRESS],
        })
      : null,
    isSubscription && usesPermit2
      ? client.readContract({
          address: PERMIT2_ADDRESS,
          abi: PERMIT2_ALLOWANCE_ABI,
          functionName: "allowance",
          args: [buyer, token.address, spender],
        })
      : null,
  ]);
  if (!permit2) return { balance, permitNonce, allowance, permit2Approval, permit2Nonce: 0 };

  const [amount, expiration, nonce] = permit2;
  // An allowance that has run out leaves nothing for other subscriptions.
  const running = expiration > now.getTime() / 1000 ? amount : 0n;
  return { balance, permitNonce, allowance: running, permit2Approval, permit2Nonce: nonce };
}

/** Permit2 can move a coin only after one approval that costs a network fee. */
export function needsApproval(checkout: PayableCheckout, reads: WalletReads): boolean {
  if (reads.permit2Approval === null) return false;
  const { amount } = termsOf(checkout);
  const needed = checkout.type === "subscription" ? amount * SUBSCRIPTION_PERIODS : amount;
  return reads.permit2Approval < needed;
}

type SignRequest =
  | ReturnType<typeof paymentIntent>
  | ReturnType<typeof subscriptionIntent>
  | ReturnType<typeof discountedSubscriptionIntent>
  | ReturnType<typeof eip2612Permit>
  | ReturnType<typeof daiPermit>
  | ReturnType<typeof permit2Transfer>
  | ReturnType<typeof permit2Allowance>;

function randomNonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return bytes.reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);
}

/**
 * Asks the wallet for both signatures and answers the body for the relay:
 * first the token's approval, then the terms, which name the seller, the
 * amount and the highest fee, so nobody can use the approval for another deal.
 */
export async function signCheckout(options: {
  checkout: PayableCheckout;
  buyer: Address;
  reads: WalletReads;
  /** When the first payment is taken, after a trial for example; null for now. */
  firstCharge: Date | null;
  now: Date;
  sign: (request: SignRequest, step: 1 | 2) => Promise<Hex>;
}): Promise<Record<string, unknown>> {
  const { checkout, buyer, reads, firstCharge, now, sign } = options;
  const { token, network, state } = checkout;
  const { chainId } = network;
  const isSubscription = checkout.type === "subscription";
  const contract = contractOf(checkout);
  const { amount, discount } = termsOf(checkout);

  if (state.maxFeeBps === null) {
    throw new CheckoutError(
      "This checkout can no longer be paid. Nothing was charged. Ask the shop for a new link.",
    );
  }
  const interval = intervalToSeconds(checkout.product.billingInterval);
  if (isSubscription && interval <= 0) {
    throw new CheckoutError(
      "This subscription is not set up correctly. Nothing was charged. Please contact the shop.",
    );
  }
  const deadline = firstCharge ? trialDeadline(firstCharge) : paymentDeadline(now);
  // One payment is allowed exactly its amount; a subscription adds to what the
  // wallet's other subscriptions still need.
  const permitValue = isSubscription ? subscriptionAllowance(amount, reads.allowance) : amount;
  const tokenDomain = {
    chainId,
    token: token.address,
    tokenName: token.name,
    tokenVersion: token.eip712Version,
  };

  let approval: Record<string, unknown>;
  if (token.scheme === "eip2612") {
    const signature = await sign(
      eip2612Permit({
        ...tokenDomain,
        owner: buyer,
        spender: contract,
        value: permitValue,
        nonce: reads.permitNonce,
        deadline,
      }),
      1,
    );
    approval = { permitValue: permitValue.toString(), ...splitSignature(signature) };
  } else if (token.scheme === "dai-permit") {
    if (isSubscription) {
      throw new CheckoutError(`${token.symbol} cannot pay for a subscription. Pick another coin.`);
    }
    const nonce = reads.permitNonce;
    const signature = await sign(
      daiPermit({ ...tokenDomain, holder: buyer, spender: contract, nonce, expiry: deadline }),
      1,
    );
    approval = { daiPermit: { nonce: nonce.toString(), ...splitSignature(signature) } };
  } else if (isSubscription) {
    const expiration = Math.floor(now.getTime() / 1000) + FIVE_YEARS;
    const details = { amount: permitValue, expiration, nonce: reads.permit2Nonce };
    approval = {
      permit2AllowanceSignature: await sign(
        permit2Allowance({
          chainId,
          token: token.address,
          spender: contract,
          ...details,
          sigDeadline: deadline,
        }),
        1,
      ),
      permit2Allowance: {
        ...details,
        amount: permitValue.toString(),
        sigDeadline: deadline.toString(),
      },
    };
  } else {
    const nonce = randomNonce();
    approval = {
      permit2Signature: await sign(
        permit2Transfer({
          chainId,
          token: token.address,
          amount,
          spender: contract,
          nonce,
          deadline,
        }),
        1,
      ),
      permit2Nonce: nonce.toString(),
    };
  }

  const terms = {
    chainId,
    contract,
    buyer,
    token: token.address,
    merchant: state.merchantWallet as Address,
    amount,
    ...sessionHashes({ id: checkout.id, productId: checkout.productId }),
    maxFeeBps: BigInt(state.maxFeeBps),
    nonce: sessionIntentNonce(checkout.id),
    deadline,
  };
  let intent: SignRequest;
  if (isSubscription) {
    const plan = {
      ...terms,
      settlement: token.scheme as "eip2612" | "permit2",
      interval: BigInt(interval),
      permitValue,
    };
    intent =
      discount && discount.amount > 0n
        ? discountedSubscriptionIntent({ ...plan, discount })
        : subscriptionIntent(plan);
  } else {
    intent = paymentIntent({ ...terms, settlement: token.scheme });
  }

  return {
    buyer,
    deadline: deadline.toString(),
    ...approval,
    intentSignature: await sign(intent, 2),
    networkKey: network.key,
    tokenSymbol: token.symbol,
    acceptPaid: firstCharge === null,
  };
}
