import { createPublicClient, encodeFunctionData, erc20Abi, type Hex, http } from "viem";
import { areContractsCurrent } from "@/lib/contract-version";
import { PAYMENT_VAULT_ABI, SUBSCRIPTION_MANAGER_ABI } from "@/lib/contracts";
import type { WebDeployment } from "@/lib/deployment";
import { getRelayerAddress, safeMessage } from "@/lib/relayer";
import { PERMIT2_ADDRESS } from "@/lib/typed-data";
import { getPlatformFeeBps } from "../../../_shared/platform-fee";
import {
  badSignature,
  explainRevert,
  feeChanged,
  RelayError,
  revertReason,
  unavailable,
  unreachable,
} from "./errors";
import { firstCharge, type Terms } from "./terms";
import type { ValidatedRelayInput } from "./validation";

const NONCE_USED_ABI = [
  {
    name: "intentNonceUsed",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "signer", type: "address" },
      { name: "nonce", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

const PERMIT_ABI = [
  {
    name: "permit",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "v", type: "uint8" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
    outputs: [],
  },
] as const;

const clientFor = (deployment: WebDeployment) =>
  createPublicClient({
    chain: deployment.chain,
    transport: http(deployment.rpcUrl, { timeout: 6_000, retryCount: 1 }),
  });

const deny = (error: RelayError) => {
  throw error;
};

/** Refusals that hold for a trial and for a payment. */
async function requireOpenContracts(
  terms: Terms,
  buyer: Hex,
  deployment: WebDeployment,
): Promise<void> {
  const [current, used] = await Promise.all([
    areContractsCurrent(deployment),
    clientFor(deployment)
      .readContract({
        address: terms.contract,
        abi: NONCE_USED_ABI,
        functionName: "intentNonceUsed",
        args: [buyer, terms.nonce],
      })
      // Contracts without this function are caught by their version.
      .catch((err) => {
        if (revertReason(err) !== null) return false;
        throw err;
      }),
    requireFeeWithinCeiling(terms, deployment),
  ]);
  if (!current) {
    deny(
      new RelayError(
        "contracts_outdated",
        "Payments are not possible right now. Nothing was charged.",
        503,
      ),
    );
  }
  if (used) {
    deny(new RelayError("session_already_relayed", "This checkout was already paid.", 409));
  }
}

/** The contract refuses a fee above the signed one; say so before sending. */
async function requireFeeWithinCeiling(terms: Terms, deployment: WebDeployment): Promise<void> {
  const fee = await getPlatformFeeBps({ ...deployment, contractAddress: terms.contract });
  if (fee > terms.maxFeeBps) deny(feeChanged());
}

/** Turns an RPC failure into an answer without its text, which holds the URL. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof RelayError) throw err;
    console.error("[relay] chain check failed:", safeMessage(err));
    throw unreachable();
  }
}

/** Would the token take this approval? The token itself checks the signature. */
export function checkTrialOnChain(
  terms: Terms,
  input: ValidatedRelayInput,
  deployment: WebDeployment,
): Promise<void> {
  return guarded(async () => {
    if ((input.permitValue ?? 0n) < terms.amount) throw badSignature();
    await Promise.all([
      requireOpenContracts(terms, input.buyer, deployment),
      clientFor(deployment)
        .simulateContract({
          address: terms.token,
          abi: PERMIT_ABI,
          functionName: "permit",
          args: [
            input.buyer,
            terms.contract,
            input.permitValue!,
            input.deadline,
            input.v!,
            input.r!,
            input.s!,
          ],
          account: getRelayerOrRefuse(),
        })
        .catch((err) => {
          if (revertReason(err) !== null) throw badSignature();
          throw err;
        }),
    ]);
  });
}

function getRelayerOrRefuse(): Hex {
  try {
    return getRelayerAddress();
  } catch (err) {
    console.error("[relay]", safeMessage(err));
    throw unavailable();
  }
}

/** The buyer's approval for a trial, as a transaction of its own. */
export const permitCall = (terms: Terms, input: ValidatedRelayInput): Hex =>
  encodeFunctionData({
    abi: PERMIT_ABI,
    functionName: "permit",
    args: [
      input.buyer,
      terms.contract,
      input.permitValue!,
      input.deadline,
      input.v!,
      input.r!,
      input.s!,
    ],
  });

/**
 * The operator pays for the gas, and a wallet with code of its own runs it when
 * the token checks the approval. Arbitrum counts the cost of its data as gas.
 */
const maxGas = (chainId: number) =>
  chainId === 42161 || chainId === 421614 ? 50_000_000n : 2_000_000n;

/** Runs the payment without sending it. Answers the gas it needs. */
export function checkPaymentOnChain(
  terms: Terms,
  input: ValidatedRelayInput,
  data: Hex,
  deployment: WebDeployment,
): Promise<bigint> {
  return guarded(async () => {
    const client = clientFor(deployment);
    const account = getRelayerOrRefuse();
    const read = { address: terms.token, abi: erc20Abi } as const;
    const [gas, balance, approved] = await Promise.all([
      // Judged last: the other answers explain a refusal better.
      client.estimateGas({ account, to: terms.contract, data }).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      ),
      client.readContract({ ...read, functionName: "balanceOf", args: [input.buyer] }),
      terms.scheme === "permit2"
        ? client.readContract({
            ...read,
            functionName: "allowance",
            args: [input.buyer, PERMIT2_ADDRESS],
          })
        : null,
      requireOpenContracts(terms, input.buyer, deployment),
    ]);
    if (balance < firstCharge(terms)) {
      throw new RelayError(
        "insufficient_balance",
        "There is not enough of this token in your wallet. Nothing was charged.",
        409,
      );
    }
    if (approved !== null && approved < firstCharge(terms)) {
      throw new RelayError(
        "approval_required",
        "Your wallet has to approve this token first. Nothing was charged.",
        409,
      );
    }
    if ("value" in gas) {
      if (gas.value <= maxGas(deployment.chainId)) return gas.value;
      console.error(`[relay] refused a payment that needs ${gas.value} gas`);
      throw explainRevert("");
    }

    const reason = await refusalOf(client, account, terms, data, gas.error);
    console.error("[relay] refused by the contract:", reason ?? safeMessage(gas.error));
    if (reason === null) throw unreachable();
    throw explainRevert(reason);
  });
}

/** Gas estimates hide the reason of a refusal; a plain call shows it. */
async function refusalOf(
  client: ReturnType<typeof clientFor>,
  account: Hex,
  terms: Terms,
  data: Hex,
  estimateError: unknown,
): Promise<string | null> {
  try {
    await client.call({ account, to: terms.contract, data });
    // Possible now although the estimate failed a moment ago: not a refusal.
    return null;
  } catch (err) {
    const text = `${safeMessage(err)} ${safeMessage(estimateError)}`;
    return /revert/i.test(text) ? text : null;
  }
}

/** The contract call for these terms and signatures. */
export function paymentCall(
  terms: Terms,
  input: ValidatedRelayInput,
  intentSignature: Hex,
): Hex {
  const common = {
    token: terms.token,
    buyer: input.buyer,
    merchant: terms.merchant,
    amount: terms.amount,
    productId: terms.productId,
    customerId: terms.customerId,
    maxFeeBps: terms.maxFeeBps,
  };
  const { deadline } = input;

  if (terms.isSubscription) {
    const plan = { ...common, interval: terms.interval, deadline };
    if (terms.scheme === "permit2") {
      const { signature, sigDeadline, ...details } = input.permit2Allowance!;
      return encodeFunctionData({
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "createSubscriptionWithPermit2",
        args: [
          plan,
          { details: { token: terms.token, ...details }, spender: terms.contract, sigDeadline },
          signature,
          intentSignature,
        ],
      });
    }
    const permit = { permitValue: input.permitValue!, v: input.v!, r: input.r!, s: input.s! };
    if (terms.discount) {
      return encodeFunctionData({
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "createSubscriptionWithPermitDiscount",
        args: [
          {
            ...plan,
            ...permit,
            discountAmount: terms.discount.amount,
            discountCycles: terms.discount.cycles,
          },
          intentSignature,
        ],
      });
    }
    return encodeFunctionData({
      abi: SUBSCRIPTION_MANAGER_ABI,
      functionName: "createSubscriptionWithPermit",
      args: [{ ...plan, ...permit }, intentSignature],
    });
  }

  switch (terms.scheme) {
    case "dai-permit": {
      const { nonce, v, r, s } = input.daiPermit!;
      return encodeFunctionData({
        abi: PAYMENT_VAULT_ABI,
        functionName: "createPaymentWithDaiPermit",
        args: [{ ...common, daiNonce: nonce, permitExpiry: deadline, v, r, s, intentSignature }],
      });
    }
    case "permit2":
      return encodeFunctionData({
        abi: PAYMENT_VAULT_ABI,
        functionName: "createPaymentWithPermit2",
        args: [
          {
            ...common,
            permit2Nonce: input.permit2Nonce!,
            permit2Deadline: deadline,
            permit2Signature: input.permit2Signature!,
            intentSignature,
          },
        ],
      });
    case "eip2612":
      return encodeFunctionData({
        abi: PAYMENT_VAULT_ABI,
        functionName: "createPaymentWithPermit",
        args: [
          { ...common, deadline },
          { deadline, v: input.v!, r: input.r!, s: input.s! },
          intentSignature,
        ],
      });
  }
}
