/**
 * The messages a buyer's wallet signs, written from the contracts alone. The
 * app's own code is not used here, so a mistake in it shows up as a refusal.
 */
import { randomBytes } from "node:crypto";
import { NETWORKS, type TokenConfig } from "@paylix/config/networks";
import { type Address, bytesToBigInt, type Hex, hexToBigInt, keccak256, parseSignature, stringToBytes, type TypedDataDomain } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { labTokenAbi, PERMIT2 } from "./contracts";
import type { Lab, LabChain } from "./lab";

export type Terms = {
  sessionId: string;
  productId: string;
  networkKey: string;
  tokenSymbol: string;
  merchantWallet: Address;
  amount: bigint;
  maxFeeBps: number;
  /** Seconds between charges; only for a subscription. */
  interval?: number;
  /** For a coupon on the first charges only; `amount` is then the full price. */
  discount?: { amount: bigint; cycles: bigint };
  /** Length of a free trial, when there is one. */
  trialSeconds?: number;
  /** Take the normal price although there is a trial. */
  acceptPaid?: boolean;
  /** Unix seconds. Default: 30 minutes from now, or long enough to charge after a trial. */
  deadline?: bigint;
};

const FLOW = { eip2612: 1, permit2: 2, "dai-permit": 3 } as const;
const fields = (list: string) =>
  list.split(",").map((f) => {
    const [type, name] = f.trim().split(" ");
    return { type, name };
  });
const randomNonce = () => bytesToBigInt(randomBytes(32));

export const hashId = (id: string) => keccak256(stringToBytes(id));

/** Signs for these terms and returns the body for POST /api/checkout/:id/relay. */
export async function signTerms(lab: Lab, buyer: PrivateKeyAccount, terms: Terms) {
  const chain = [lab.live, lab.test].find((c) => c.networkKey === terms.networkKey) as LabChain;
  const token = (NETWORKS[chain.networkKey].tokens as Record<string, TokenConfig>)[terms.tokenSymbol];
  const tokenAddress = chain.tokens[terms.tokenSymbol];
  const isSubscription = terms.interval !== undefined;
  const contract = isSubscription ? chain.manager : chain.vault;
  const abi = isSubscription ? lab.abi.manager : lab.abi.vault;
  // Version 2 of the contracts takes any unused nonce, earlier ones the next.
  const version2 = abi.some((e) => e.type === "function" && e.name === "intentNonceUsed");
  const trial = terms.acceptPaid ? 0 : (terms.trialSeconds ?? 0);
  // After a trial there must be time to try a failed charge again: 1 + 3 + 7 days and one spare.
  const lifetime = trial > 0 ? trial + (version2 ? 288 : 48) * 3600 : 30 * 60;
  const deadline = terms.deadline ?? BigInt(Math.floor(lab.now().getTime() / 1000) + lifetime);
  const permitValue = isSubscription ? terms.amount * 1000n : terms.amount;
  const { client, chainId } = chain;
  const sign = (domain: TypedDataDomain, types: Record<string, { type: string; name: string }[]>, primaryType: string, message: Record<string, unknown>) =>
    buyer.signTypedData({ domain: { ...domain, chainId }, types, primaryType, message } as never);
  const tokenNonce = () =>
    client.readContract({ address: tokenAddress, abi: labTokenAbi, functionName: "nonces", args: [buyer.address] });
  const tokenDomain = { name: token.name, version: token.eip712Version, verifyingContract: tokenAddress };
  const vrs = (signature: Hex) => {
    const { r, s, yParity } = parseSignature(signature);
    return { v: yParity + 27, r, s };
  };

  let permit: Record<string, unknown>;
  if (token.signatureScheme === "eip2612") {
    const signature = await sign(
      tokenDomain,
      { Permit: fields("address owner,address spender,uint256 value,uint256 nonce,uint256 deadline") },
      "Permit",
      { owner: buyer.address, spender: contract, value: permitValue, nonce: await tokenNonce(), deadline },
    );
    permit = { ...vrs(signature), permitValue: permitValue.toString() };
  } else if (token.signatureScheme === "dai-permit") {
    const nonce = await tokenNonce();
    const signature = await sign(
      tokenDomain,
      { Permit: fields("address holder,address spender,uint256 nonce,uint256 expiry,bool allowed") },
      "Permit",
      { holder: buyer.address, spender: contract, nonce, expiry: deadline, allowed: true },
    );
    permit = { daiPermit: { nonce: nonce.toString(), ...vrs(signature) } };
  } else if (isSubscription) {
    const [, , nonce] = await client.readContract({
      address: PERMIT2,
      abi: [{
        name: "allowance", type: "function", stateMutability: "view",
        inputs: fields("address a,address b,address c"),
        outputs: fields("uint160 amount,uint48 expiration,uint48 nonce"),
      }] as const,
      functionName: "allowance",
      args: [buyer.address, tokenAddress, contract] as never,
    }) as unknown as [bigint, number, number];
    const expiration = Number(deadline) + 5 * 365 * 86400;
    const signature = await sign(
      { name: "Permit2", verifyingContract: PERMIT2 },
      {
        PermitSingle: fields("PermitDetails details,address spender,uint256 sigDeadline"),
        PermitDetails: fields("address token,uint160 amount,uint48 expiration,uint48 nonce"),
      },
      "PermitSingle",
      { details: { token: tokenAddress, amount: permitValue, expiration, nonce }, spender: contract, sigDeadline: deadline },
    );
    permit = {
      permit2Allowance: { amount: permitValue.toString(), expiration, nonce, sigDeadline: deadline.toString() },
      permit2AllowanceSignature: signature,
    };
  } else {
    const nonce = randomNonce();
    const signature = await sign(
      { name: "Permit2", verifyingContract: PERMIT2 },
      {
        PermitTransferFrom: fields("TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline"),
        TokenPermissions: fields("address token,uint256 amount"),
      },
      "PermitTransferFrom",
      { permitted: { token: tokenAddress, amount: terms.amount }, spender: contract, nonce, deadline },
    );
    permit = { permit2Nonce: nonce.toString(), permit2Signature: signature };
  }

  // One nonce per checkout, so the contract itself refuses to be paid twice for it.
  const nonce = version2
    ? hexToBigInt(hashId(terms.sessionId))
    : ((await client.readContract({ address: contract, abi, functionName: "getIntentNonce", args: [buyer.address] })) as bigint);
  const common = {
    buyer: buyer.address, token: tokenAddress, merchant: terms.merchantWallet, amount: terms.amount,
    productId: hashId(terms.productId), customerId: hashId(terms.sessionId),
    maxFeeBps: BigInt(terms.maxFeeBps), flow: FLOW[token.signatureScheme as keyof typeof FLOW], nonce, deadline,
  };
  const subscriptionType = terms.discount ? "SubscriptionIntentDiscount" : "SubscriptionIntent";
  const intentSignature = isSubscription
    ? await sign(
        { name: "Paylix SubscriptionManager", version: "1", verifyingContract: contract },
        { [subscriptionType]: fields(`address buyer,address token,address merchant,uint256 amount,uint256 interval,bytes32 productId,bytes32 customerId,uint256 permitValue,${terms.discount ? "uint256 discountAmount,uint256 discountCycles," : ""}uint256 maxFeeBps,uint8 flow,uint256 nonce,uint256 deadline`) },
        subscriptionType,
        {
          ...common, interval: BigInt(terms.interval!), permitValue,
          ...(terms.discount ? { discountAmount: terms.discount.amount, discountCycles: terms.discount.cycles } : {}),
        },
      )
    : await sign(
        { name: "Paylix PaymentVault", version: "1", verifyingContract: contract },
        { PaymentIntent: fields("address buyer,address token,address merchant,uint256 amount,bytes32 productId,bytes32 customerId,uint256 maxFeeBps,uint8 flow,uint256 nonce,uint256 deadline") },
        "PaymentIntent",
        common,
      );

  return {
    buyer: buyer.address,
    deadline: deadline.toString(),
    ...permit,
    intentSignature,
    ...(terms.acceptPaid ? { acceptPaid: true } : {}),
    networkKey: terms.networkKey,
    tokenSymbol: terms.tokenSymbol,
  };
}
