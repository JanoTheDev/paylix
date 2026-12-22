/**
 * Every message a buyer signs, and how long each signature lives. Used by the
 * browser that asks for the signature and by the server that checks it, so
 * the two cannot drift apart.
 *
 * Field order follows the typehash strings in packages/contracts/src. Changing
 * the order changes the digest and every signature fails.
 */
import {
  concatHex,
  type Hex,
  hexToBigInt,
  isHex,
  keccak256,
  numberToHex,
  size,
  sliceHex,
  stringToBytes,
} from "viem";
import { FLOW_DAI_PERMIT, FLOW_EIP2612, FLOW_PERMIT2 } from "./contracts";

type Address = `0x${string}`;

export const PERMIT2_ADDRESS = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

/** How many periods a new subscription may collect before a new approval. */
export const SUBSCRIPTION_PERIODS = 1000n;

const PAYMENT_SIGNATURE_SECONDS = 30 * 60;
/** The server refuses to relay a payment signature that lives longer. */
export const MAX_PAYMENT_SIGNATURE_SECONDS = 60 * 60;

/**
 * A failed first charge is tried again after 24, 72 and 168 hours, one wait
 * after the other, so the signature has to outlive 11 days. One day is spare.
 */
export const TRIAL_RETRY_SECONDS = (24 + 72 + 168 + 24) * 60 * 60;

const toSeconds = (date: Date) => Math.floor(date.getTime() / 1000);

export function paymentDeadline(now: Date = new Date()): bigint {
  return BigInt(toSeconds(now) + PAYMENT_SIGNATURE_SECONDS);
}

export function trialDeadline(trialEndsAt: Date): bigint {
  return BigInt(toSeconds(trialEndsAt) + TRIAL_RETRY_SECONDS);
}

/** The ids of a checkout as the contracts and their events carry them. */
export function sessionHashes(session: { id: string; productId: string }) {
  return {
    productId: keccak256(stringToBytes(session.productId)),
    customerId: keccak256(stringToBytes(session.id)),
  };
}

/**
 * Fixed per checkout: the contract accepts each nonce once per wallet, so one
 * wallet can never pay the same checkout twice, whatever the server does.
 */
export function sessionIntentNonce(sessionId: string): bigint {
  return hexToBigInt(keccak256(stringToBytes(sessionId)));
}

/** Half the order of secp256k1; the contracts refuse a larger `s`. */
const MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

/** Some wallets answer `v` as 0 or 1; the contracts expect 27 or 28. */
export function splitSignature(signature: Hex): { r: Hex; s: Hex; v: number } {
  if (!isHex(signature) || size(signature) !== 65) {
    throw new Error("This wallet's signature type is not supported.");
  }
  const v = Number(sliceHex(signature, 64, 65));
  return {
    r: sliceHex(signature, 0, 32),
    s: sliceHex(signature, 32, 64),
    v: v < 27 ? v + 27 : v,
  };
}

/** False for signatures the contracts would refuse although they recover. */
export function isCanonicalSignature(signature: Hex): boolean {
  const { s, v } = splitSignature(signature);
  return (v === 27 || v === 28) && hexToBigInt(s) <= MAX_S;
}

/** What the contracts take as `intentSignature`: r, s, v and then the nonce. */
export function packIntentSignature(signature: Hex, nonce: bigint): Hex {
  const { r, s, v } = splitSignature(signature);
  return concatHex([r, s, numberToHex(v, { size: 1 }), numberToHex(nonce, { size: 32 })]);
}

// ── Paylix messages ────────────────────────────────────────────────

export type Settlement = "eip2612" | "permit2" | "dai-permit";

const FLOWS = {
  eip2612: FLOW_EIP2612,
  permit2: FLOW_PERMIT2,
  "dai-permit": FLOW_DAI_PERMIT,
} as const;

interface IntentFields {
  buyer: Address;
  token: Address;
  merchant: Address;
  amount: bigint;
  productId: Hex;
  customerId: Hex;
  maxFeeBps: bigint;
  nonce: bigint;
  deadline: bigint;
}

interface Contract {
  chainId: number;
  /** The contract that settles the intent. */
  contract: Address;
}

const vaultDomain = ({ chainId, contract }: Contract) =>
  ({
    name: "Paylix PaymentVault",
    version: "1",
    chainId,
    verifyingContract: contract,
  }) as const;

const managerDomain = ({ chainId, contract }: Contract) =>
  ({
    name: "Paylix SubscriptionManager",
    version: "1",
    chainId,
    verifyingContract: contract,
  }) as const;

export function paymentIntent(
  args: Contract & IntentFields & { settlement: Settlement },
) {
  return {
    domain: vaultDomain(args),
    types: {
      PaymentIntent: [
        { name: "buyer", type: "address" },
        { name: "token", type: "address" },
        { name: "merchant", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "productId", type: "bytes32" },
        { name: "customerId", type: "bytes32" },
        { name: "maxFeeBps", type: "uint256" },
        { name: "flow", type: "uint8" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "PaymentIntent",
    message: {
      buyer: args.buyer,
      token: args.token,
      merchant: args.merchant,
      amount: args.amount,
      productId: args.productId,
      customerId: args.customerId,
      maxFeeBps: args.maxFeeBps,
      flow: FLOWS[args.settlement],
      nonce: args.nonce,
      deadline: args.deadline,
    },
  } as const;
}

export interface SubscriptionDiscount {
  /** Taken off each of the first `cycles` charges, in base units. */
  amount: bigint;
  cycles: bigint;
}

export type SubscriptionIntentArgs = Contract &
  IntentFields & {
    settlement: Exclude<Settlement, "dai-permit">;
    interval: bigint;
    /** The approval that goes with it: permit value or Permit2 amount. */
    permitValue: bigint;
  };

export function subscriptionIntent(args: SubscriptionIntentArgs) {
  return {
    domain: managerDomain(args),
    types: {
      SubscriptionIntent: [
        { name: "buyer", type: "address" },
        { name: "token", type: "address" },
        { name: "merchant", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "interval", type: "uint256" },
        { name: "productId", type: "bytes32" },
        { name: "customerId", type: "bytes32" },
        { name: "permitValue", type: "uint256" },
        { name: "maxFeeBps", type: "uint256" },
        { name: "flow", type: "uint8" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "SubscriptionIntent",
    message: {
      buyer: args.buyer,
      token: args.token,
      merchant: args.merchant,
      amount: args.amount,
      interval: args.interval,
      productId: args.productId,
      customerId: args.customerId,
      permitValue: args.permitValue,
      maxFeeBps: args.maxFeeBps,
      flow: FLOWS[args.settlement],
      nonce: args.nonce,
      deadline: args.deadline,
    },
  } as const;
}

/** For "once" and "repeating" coupons. `amount` is the price without them. */
export function discountedSubscriptionIntent(
  args: SubscriptionIntentArgs & { discount: SubscriptionDiscount },
) {
  return {
    domain: managerDomain(args),
    types: {
      SubscriptionIntentDiscount: [
        { name: "buyer", type: "address" },
        { name: "token", type: "address" },
        { name: "merchant", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "interval", type: "uint256" },
        { name: "productId", type: "bytes32" },
        { name: "customerId", type: "bytes32" },
        { name: "permitValue", type: "uint256" },
        { name: "discountAmount", type: "uint256" },
        { name: "discountCycles", type: "uint256" },
        { name: "maxFeeBps", type: "uint256" },
        { name: "flow", type: "uint8" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "SubscriptionIntentDiscount",
    message: {
      buyer: args.buyer,
      token: args.token,
      merchant: args.merchant,
      amount: args.amount,
      interval: args.interval,
      productId: args.productId,
      customerId: args.customerId,
      permitValue: args.permitValue,
      discountAmount: args.discount.amount,
      discountCycles: args.discount.cycles,
      maxFeeBps: args.maxFeeBps,
      flow: FLOWS[args.settlement],
      nonce: args.nonce,
      deadline: args.deadline,
    },
  } as const;
}

/** Signed by the subscriber: this wallet may pay for my subscription. */
export function backupPayerAuth(
  args: Contract & {
    subscriptionId: bigint;
    backup: Address;
    nonce: bigint;
    deadline: bigint;
  },
) {
  return {
    domain: managerDomain(args),
    types: {
      BackupPayerAuth: [
        { name: "subscriptionId", type: "uint256" },
        { name: "backup", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "BackupPayerAuth",
    message: {
      subscriptionId: args.subscriptionId,
      backup: args.backup,
      nonce: args.nonce,
      deadline: args.deadline,
    },
  } as const;
}

/** Signed by the backup wallet: I pay for this subscription, up to a limit. */
export function backupPayerConsent(
  args: Contract & {
    subscriptionId: bigint;
    subscriber: Address;
    token: Address;
    maxAmount: bigint;
    nonce: bigint;
    deadline: bigint;
  },
) {
  return {
    domain: managerDomain(args),
    types: {
      BackupPayerConsent: [
        { name: "subscriptionId", type: "uint256" },
        { name: "subscriber", type: "address" },
        { name: "token", type: "address" },
        { name: "maxAmount", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "BackupPayerConsent",
    message: {
      subscriptionId: args.subscriptionId,
      subscriber: args.subscriber,
      token: args.token,
      maxAmount: args.maxAmount,
      nonce: args.nonce,
      deadline: args.deadline,
    },
  } as const;
}

// ── Token approvals ────────────────────────────────────────────────

const MAX_UINT160 = (1n << 160n) - 1n;

/**
 * An approval replaces the one before it, so a new subscription signs for what
 * the wallet's other subscriptions still need as well.
 */
export function subscriptionAllowance(amount: bigint, currentAllowance: bigint): bigint {
  const total = currentAllowance + amount * SUBSCRIPTION_PERIODS;
  return total > MAX_UINT160 ? MAX_UINT160 : total;
}

interface TokenDomain {
  chainId: number;
  token: Address;
  /** `name` and `eip712Version` of the token in the network registry. */
  tokenName: string;
  tokenVersion: string;
}

const tokenDomain = (args: TokenDomain) =>
  ({
    name: args.tokenName,
    version: args.tokenVersion,
    chainId: args.chainId,
    verifyingContract: args.token,
  }) as const;

export function eip2612Permit(
  args: TokenDomain & {
    owner: Address;
    spender: Address;
    value: bigint;
    nonce: bigint;
    deadline: bigint;
  },
) {
  return {
    domain: tokenDomain(args),
    types: {
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Permit",
    message: {
      owner: args.owner,
      spender: args.spender,
      value: args.value,
      nonce: args.nonce,
      deadline: args.deadline,
    },
  } as const;
}

/** DAI's own permit has no amount: it approves everything. */
export function daiPermit(
  args: TokenDomain & {
    holder: Address;
    spender: Address;
    nonce: bigint;
    expiry: bigint;
  },
) {
  return {
    domain: tokenDomain(args),
    types: {
      Permit: [
        { name: "holder", type: "address" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "expiry", type: "uint256" },
        { name: "allowed", type: "bool" },
      ],
    },
    primaryType: "Permit",
    message: {
      holder: args.holder,
      spender: args.spender,
      nonce: args.nonce,
      expiry: args.expiry,
      allowed: true,
    },
  } as const;
}

const permit2Domain = (chainId: number) =>
  ({ name: "Permit2", chainId, verifyingContract: PERMIT2_ADDRESS }) as const;

/** One payment through Permit2. `nonce` is any unused random uint256. */
export function permit2Transfer(args: {
  chainId: number;
  token: Address;
  amount: bigint;
  spender: Address;
  nonce: bigint;
  deadline: bigint;
}) {
  return {
    domain: permit2Domain(args.chainId),
    types: {
      PermitTransferFrom: [
        { name: "permitted", type: "TokenPermissions" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
      TokenPermissions: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint256" },
      ],
    },
    primaryType: "PermitTransferFrom",
    message: {
      permitted: { token: args.token, amount: args.amount },
      spender: args.spender,
      nonce: args.nonce,
      deadline: args.deadline,
    },
  } as const;
}

/**
 * Repeated charges through Permit2. Read `nonce` from Permit2's
 * `allowance(owner, token, spender)`; `sigDeadline` equals the intent's.
 */
export function permit2Allowance(args: {
  chainId: number;
  token: Address;
  amount: bigint;
  expiration: number;
  nonce: number;
  spender: Address;
  sigDeadline: bigint;
}) {
  return {
    domain: permit2Domain(args.chainId),
    types: {
      PermitSingle: [
        { name: "details", type: "PermitDetails" },
        { name: "spender", type: "address" },
        { name: "sigDeadline", type: "uint256" },
      ],
      PermitDetails: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint160" },
        { name: "expiration", type: "uint48" },
        { name: "nonce", type: "uint48" },
      ],
    },
    primaryType: "PermitSingle",
    message: {
      details: {
        token: args.token,
        amount: args.amount,
        expiration: args.expiration,
        nonce: args.nonce,
      },
      spender: args.spender,
      sigDeadline: args.sigDeadline,
    },
  } as const;
}

// ── What a subscription costs on chain ─────────────────────────────

/**
 * The contract stores the full price and takes a "once" or "repeating" coupon
 * off the first charges itself. The checkout's `amount` is the first charge.
 */
export function subscriptionTerms(
  session: { amount: bigint; subtotalAmount: bigint | null; taxRateBps: number | null },
  coupon: { duration: string; durationInCycles: number | null } | null,
): { amount: bigint; discount: SubscriptionDiscount | null } {
  if (!coupon || coupon.duration === "forever" || session.subtotalAmount === null) {
    return { amount: session.amount, discount: null };
  }
  const full =
    session.subtotalAmount +
    (session.subtotalAmount * BigInt(session.taxRateBps ?? 0)) / 10_000n;
  return {
    amount: full,
    discount: {
      amount: full - session.amount,
      cycles: BigInt(coupon.duration === "once" ? 1 : (coupon.durationInCycles ?? 1)),
    },
  };
}
