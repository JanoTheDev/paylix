import { getToken, type NetworkKey } from "@paylix/config/networks";
import { NextResponse } from "next/server";
import { BaseError, ContractFunctionRevertedError, erc20Abi, type Hex } from "viem";
import { z } from "zod/v4";
import { apiError } from "@/lib/api-error";
import { evmAddressSchema } from "@/lib/api-schemas/shared";
import { recordAudit } from "@/lib/audit";
import { deploymentOf, readOnChain } from "@/lib/cancel-on-chain";
import {
  ERC20_PERMIT_ABI,
  ON_CHAIN_SUBSCRIPTION_STATUS,
  SUBSCRIPTION_MANAGER_ABI,
} from "@/lib/contracts";
import { requirePortalCustomer } from "@/lib/portal-auth";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { createRelayerClient, safeMessage } from "@/lib/relayer";
import { findSubscription, payNow } from "@/lib/subscription-actions";
import { parseWith, readJsonBody } from "../../../../_shared/http";
import { customerAccess } from "../../../_action";

/**
 * A second wallet that pays when the first one cannot. Three signatures are
 * needed: the subscriber allows the wallet, the wallet agrees to pay for this
 * subscription up to a limit per charge, and the wallet approves the token.
 * An approval alone is not consent: many wallets have one left over.
 */

/** Charges a new backup wallet approves in advance. */
const MAX_PERIODS = 12n;
const MAX_VALID_SECONDS = 60 * 60;
const RECEIPT_TIMEOUT_MS = 30_000;
/** The operator pays for each one, and a customer can take a wallet off again. */
const TRIES_PER_DAY = 10;

type Params = { params: Promise<{ id: string }> };

/** The subscription on its contract, or the answer that says why not. */
async function open(request: Request, id: string, input: Record<string, unknown>) {
  const portal = await requirePortalCustomer(request, input);
  if (!portal.ok) return portal.response;
  const access = customerAccess(request, portal.customer);
  const sub = await findSubscription(access, id);
  if (!sub) return apiError("not_found", "Subscription not found", 404);
  if (!sub.onChainId) {
    return apiError("not_onchain", "Add a backup wallet after the first payment.", 409);
  }
  if (!["active", "past_due", "paused"].includes(sub.status) || sub.cancelRequestedAt) {
    return apiError("invalid_status", "This subscription has ended.", 409);
  }
  const token = getToken(sub.networkKey as NetworkKey, sub.tokenSymbol);
  if (token.signatureScheme !== "eip2612") {
    return apiError("not_supported", `${sub.tokenSymbol} does not work with a backup wallet.`, 409);
  }
  const deployment = deploymentOf(sub);
  if (!deployment) {
    return apiError("deployment_mismatch", "This server no longer serves this subscription.", 409);
  }
  try {
    const chain = await readOnChain(deployment, sub.onChainId);
    if (
      chain.status !== ON_CHAIN_SUBSCRIPTION_STATUS.Active &&
      chain.status !== ON_CHAIN_SUBSCRIPTION_STATUS.PastDue
    ) {
      return apiError("invalid_status", "This subscription has ended.", 409);
    }
    return { access, sub, token, deployment, chain, client: createRelayerClient(deployment) };
  } catch (err) {
    console.error(`[portal] reading ${id} failed:`, safeMessage(err));
    return apiError("chain_unavailable", "The network could not be reached. Try again.", 503);
  }
}

/** Everything the wallets sign over; with `backup`, that wallet's counters too. */
export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  const query = Object.fromEntries(new URL(request.url).searchParams);
  const found = await open(request, id, query);
  if (found instanceof NextResponse) return found;
  const { sub, token, deployment, chain, client } = found;
  const wallet = evmAddressSchema.safeParse(query.backup);
  const backup = wallet.success ? (wallet.data as Hex) : null;

  const manager = { address: deployment.subscriptionManager, abi: SUBSCRIPTION_MANAGER_ABI } as const;
  const erc20 = { address: chain.token, abi: erc20Abi } as const;
  try {
    const [backups, authNonce, wants] = await Promise.all([
      client.readContract({
        ...manager,
        functionName: "getSubscriptionBackups",
        args: [BigInt(sub.onChainId as string)],
      }),
      client.readContract({ ...manager, functionName: "getBackupAuthNonce", args: [chain.subscriber] }),
      backup &&
        Promise.all([
          client.readContract({ ...manager, functionName: "getBackupConsentNonce", args: [backup] }),
          client.readContract({
            address: chain.token,
            abi: ERC20_PERMIT_ABI,
            functionName: "nonces",
            args: [backup],
          }),
          client.readContract({
            ...erc20,
            functionName: "allowance",
            args: [backup, deployment.subscriptionManager],
          }),
        ]),
    ]);
    return NextResponse.json({
      // The browser's clock may be wrong, and the deadlines are checked here.
      now: Math.floor(Date.now() / 1000),
      chainId: deployment.chainId,
      contract: deployment.subscriptionManager,
      onChainId: sub.onChainId,
      subscriber: chain.subscriber,
      amount: chain.amount.toString(),
      token: {
        address: chain.token,
        symbol: sub.tokenSymbol,
        name: token.name,
        version: token.eip712Version,
        decimals: token.decimals,
      },
      backups,
      authNonce: authNonce.toString(),
      backup: wants && {
        consentNonce: wants[0].toString(),
        permitNonce: wants[1].toString(),
        // An approval replaces the one before it, so what the wallet's own
        // subscriptions still need is signed for again.
        permitValue: (wants[2] + chain.amount * MAX_PERIODS).toString(),
      },
    });
  } catch (err) {
    console.error(`[portal] backup wallets of ${id} not readable:`, safeMessage(err));
    return apiError("chain_unavailable", "The network could not be reached. Try again.", 503);
  }
}

const signature = z.string().regex(/^0x[0-9a-fA-F]{130}$/, "A signature must be 65 bytes of hex.");
const word = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const units = z.string().regex(/^\d{1,78}$/, "Amounts are whole numbers of the smallest unit.");
const seconds = z.number().int().positive();

const schema = z.object({
  customerId: z.string(),
  token: z.string().optional(),
  backup: evmAddressSchema,
  /** BackupPayerAuth, signed by the subscriber. */
  subscriberAuthSig: signature,
  authDeadline: seconds,
  /** BackupPayerConsent, signed by the backup wallet, which also set the limit. */
  backupConsentSig: signature,
  maxAmount: units,
  consentDeadline: seconds,
  permitValue: units,
  permitDeadline: seconds,
  v: z.number().int(),
  r: word,
  s: word,
});

/** What the contract answers when it refuses, in words for the customer. */
const REFUSALS: Record<string, string> = {
  "Already added": "This wallet is already a backup of this subscription.",
  "Too many backups": "A subscription can have five backup wallets at most.",
  "Invalid backup": "The backup has to be another wallet than the one that pays now.",
  "Bad subscriber auth": "The first signature did not come from the wallet that pays now. Please sign again.",
  "Bad backup consent": "The backup wallet's signature does not fit. Please sign again.",
};

export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(schema, body.data);
  if (!parsed.ok) return parsed.response;
  const p = parsed.data;
  const found = await open(request, id, p);
  if (found instanceof NextResponse) return found;
  const { access, sub, deployment, chain, client } = found;

  // Only refusals: what was signed cannot be changed here.
  const maxAmount = BigInt(p.maxAmount);
  const permitValue = BigInt(p.permitValue);
  if (maxAmount <= 0n) return apiError("invalid_cap", "The limit must be more than zero.");
  if (permitValue < maxAmount) {
    return apiError("permit_below_cap", "The approval is lower than the limit.");
  }
  const now = Math.floor(Date.now() / 1000);
  for (const deadline of [p.authDeadline, p.consentDeadline, p.permitDeadline]) {
    if (deadline <= now) return apiError("deadline_passed", "The signature has expired. Please sign again.");
    if (deadline > now + MAX_VALID_SECONDS) {
      return apiError("deadline_out_of_window", "The signature is valid for too long.");
    }
  }

  try {
    // A renewal that is missed for months must not empty the wallet at once.
    const allowance = await client.readContract({
      address: chain.token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [p.backup as Hex, deployment.subscriptionManager],
    });
    if (permitValue > allowance + maxAmount * MAX_PERIODS) {
      return apiError("permit_too_large", `The approval may cover ${MAX_PERIODS} payments at most.`);
    }
    const { ok } = await checkRateLimitAsync(`relay-backup:${sub.customerId}`, TRIES_PER_DAY, 86_400_000);
    if (!ok) return apiError("rate_limited", "Too many tries for today. Try again tomorrow.", 429);
    const txHash = await client.writeContract({
      address: deployment.subscriptionManager,
      abi: SUBSCRIPTION_MANAGER_ABI,
      functionName: "addSubscriptionBackupPayer",
      args: [
        {
          subscriptionId: BigInt(sub.onChainId as string),
          backup: p.backup as Hex,
          authDeadline: BigInt(p.authDeadline),
          maxAmount,
          consentDeadline: BigInt(p.consentDeadline),
          permitValue,
          permitDeadline: BigInt(p.permitDeadline),
          v: p.v,
          r: p.r as Hex,
          s: p.s as Hex,
        },
        p.subscriberAuthSig as Hex,
        p.backupConsentSig as Hex,
      ],
    });
    const receipt = await client.waitForTransactionReceipt({
      hash: txHash,
      timeout: RECEIPT_TIMEOUT_MS,
    });
    if (receipt.status !== "success") throw new Error(`${txHash} was reverted`);
    void recordAudit({
      organizationId: sub.organizationId,
      livemode: sub.livemode,
      action: "subscription.backup_wallet_added",
      resourceType: "subscription",
      resourceId: sub.id,
      details: { backup: p.backup, by: "customer" },
      ipAddress: access.ipAddress,
    });
    // The overdue payment is what the wallet was added for.
    if (sub.status === "past_due") await payNow(access, id);
    return NextResponse.json({ txHash });
  } catch (err) {
    const revert =
      err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : null;
    const reason = revert instanceof ContractFunctionRevertedError ? (revert.reason ?? "") : "";
    console.error(`[portal] backup wallet of ${id} not added:`, safeMessage(err));
    return REFUSALS[reason]
      ? apiError("invalid_state", REFUSALS[reason], 409)
      : apiError("relay_failed", "The backup wallet was not added. Try again in a few minutes.", 502);
  }
}
