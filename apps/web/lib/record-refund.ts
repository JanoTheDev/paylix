import { getToken, type NetworkKey, resolveTokenAddress } from "@paylix/config/networks";
import { customers, payments, refundRequests, refunds } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, eq, sql } from "drizzle-orm";
import type { NextResponse } from "next/server";
import { createPublicClient, http, TransactionReceiptNotFoundError } from "viem";
import { isUuid } from "@/app/api/_shared/pagination";
import { baseUnitsPerCentFor } from "@/app/api/_shared/token-scale";
import { apiError } from "./api-error";
import { recordAudit } from "./audit";
import { db } from "./db";
import { resolveDeploymentForMode, type WebDeployment } from "./deployment";
import { orgScope } from "./org-scope";
import type { Caller } from "./require-active-org";
import { decodeTransferLogs, verifyRefund } from "./verify-refund";

type Refund = typeof refunds.$inferSelect;
type Result = { ok: true; refund: Refund } | { ok: false; response: NextResponse };

const fail = (code: string, message: string, status = 409): Result => ({
  ok: false,
  response: apiError(code, message, status),
});

const REASONS: Record<string, string> = {
  no_transfer: "The transaction holds no token transfer.",
  wrong_token: "The transaction moved another token than the payment.",
  wrong_sender: "The transfer was not sent from the wallet that received the payment.",
  wrong_recipient: "The transfer did not go to the wallet that paid.",
  insufficient_amount: "The transfer is smaller than the refund.",
  invalid_amount: "The refund amount is not valid.",
};

/** Thrown inside the transaction, so that everything written so far is undone. */
class Refused extends Error {
  constructor(readonly result: Result) {
    super("refund refused");
  }
}

function isUniqueViolation(err: unknown): boolean {
  const cause = err instanceof Error && err.cause ? err.cause : err;
  return (cause as { code?: string } | null)?.code === "23505";
}

/**
 * Records a refund the merchant already sent, after checking the transfer on
 * chain. Each transfer proves one refund, and refunds never exceed the payment,
 * also when several arrive at once: the row updates below decide, not the reads.
 *
 * With `refundRequestId` the customer's request is approved in the same step.
 */
export async function recordRefund(input: {
  caller: Caller;
  paymentId: string;
  /** Cents. */
  amount: number;
  reason: string | null;
  txHash: string;
  refundRequestId?: string;
  ipAddress?: string | null;
}): Promise<Result> {
  const { caller, amount, reason, refundRequestId } = input;
  const { organizationId, livemode, userId } = caller;
  const txHash = input.txHash.toLowerCase();

  if (!isUuid(input.paymentId)) return fail("not_found", "Payment not found", 404);
  const [found] = await db
    .select({ payment: payments, customerId: customers.customerId })
    .from(payments)
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .where(and(eq(payments.id, input.paymentId), orgScope(payments, caller)))
    .limit(1);
  if (!found) return fail("not_found", "Payment not found", 404);
  const { payment, customerId } = found;
  if (payment.status !== "confirmed") {
    return fail("invalid_status", "Only confirmed payments can be refunded");
  }
  if (!payment.fromAddress || !payment.toAddress) {
    return fail("missing_addresses", "Payment is missing buyer/merchant addresses");
  }
  if (payment.refundedCents + amount > payment.amount) {
    return fail("over_refund", "The refund is more than what is left of the payment.");
  }

  let deployment: WebDeployment | null = null;
  try {
    deployment = resolveDeploymentForMode(livemode);
  } catch (err) {
    console.error("[refund] no deployment for this mode:", err);
  }
  if (!deployment || deployment.networkKey !== payment.chain) {
    return fail(
      "network_unavailable",
      `This server is not connected to ${payment.chain}, so it cannot check the transfer.`,
    );
  }

  const baseUnitsPerCent = baseUnitsPerCentFor(payment.chain, payment.token);
  let tokenAddress: string | null = null;
  try {
    tokenAddress =
      payment.token === "USDC"
        ? deployment.usdcAddress
        : resolveTokenAddress(getToken(payment.chain as NetworkKey, payment.token));
  } catch {
    // Reported below.
  }
  if (baseUnitsPerCent === null || !tokenAddress) {
    return fail(
      "unsupported_token",
      `Token ${payment.token} on ${payment.chain} is not known, so the transfer cannot be checked.`,
    );
  }

  const client = createPublicClient({
    chain: deployment.chain,
    transport: http(deployment.rpcUrl),
  });
  let receipt: Awaited<ReturnType<typeof client.getTransactionReceipt>>;
  try {
    receipt = await client.getTransactionReceipt({ hash: txHash as `0x${string}` });
  } catch (err) {
    if (err instanceof TransactionReceiptNotFoundError) {
      return fail("tx_not_found", "Transaction not found on-chain");
    }
    // The message holds the RPC address, so it stays in the log.
    console.error("[refund] could not read the receipt:", err);
    return fail("chain_unavailable", "The network could not be reached. Try again.", 503);
  }
  if (receipt.status !== "success") {
    return fail("tx_reverted", "Transaction did not succeed");
  }
  if (
    payment.txHash?.toLowerCase() === txHash ||
    (payment.blockNumber !== null && receipt.blockNumber < BigInt(payment.blockNumber))
  ) {
    return fail("refund_invalid", "The transfer is not newer than the payment.");
  }

  // Transfers of this transaction that already prove a refund. A row without
  // a position was recorded before positions were kept and stands for all.
  const used = await db
    .select({ logIndex: refunds.logIndex })
    .from(refunds)
    .where(and(eq(refunds.networkKey, payment.chain), eq(refunds.txHash, txHash)));
  const usedIndexes = new Set(used.map((row) => row.logIndex));
  const transfers = decodeTransferLogs(receipt.logs);
  const free = usedIndexes.has(null)
    ? []
    : transfers.filter((log) => !usedIndexes.has(log.logIndex ?? null));

  const verdict = verifyRefund({
    transferLogs: free,
    payment: {
      fromAddress: payment.fromAddress,
      toAddress: payment.toAddress,
      refundedCents: payment.refundedCents,
      amountCents: payment.amount,
    },
    usdcAddress: tokenAddress,
    refundCents: amount,
    baseUnitsPerCent,
  });
  if (!verdict.ok) {
    if (used.length > 0) return fail("duplicate", "Refund tx already recorded");
    return fail("refund_invalid", REASONS[verdict.reason] ?? "The transfer does not match.");
  }

  let refund: Refund;
  try {
    refund = await db.transaction(async (tx) => {
      const [charged] = await tx
        .update(payments)
        .set({
          refundedCents: sql`${payments.refundedCents} + ${amount}`,
          refundedAt: new Date(),
        })
        .where(
          and(
            eq(payments.id, payment.id),
            sql`${payments.refundedCents} + ${amount} <= ${payments.amount}`,
          ),
        )
        .returning({ id: payments.id });
      if (!charged) {
        throw new Refused(
          fail("over_refund", "The refund is more than what is left of the payment."),
        );
      }

      const [row] = await tx
        .insert(refunds)
        .values({
          paymentId: payment.id,
          organizationId,
          amount,
          reason,
          networkKey: payment.chain,
          txHash,
          logIndex: verdict.logIndex,
          status: "confirmed",
          createdBy: userId,
          livemode,
        })
        .returning();

      const event = { organizationId, livemode };
      const facts = {
        paymentId: payment.id,
        refundId: row.id,
        customerId,
        amount,
        txHash,
        metadata: payment.metadata ?? {},
      };
      if (refundRequestId) {
        const [approved] = await tx
          .update(refundRequests)
          .set({
            status: "approved",
            decidedBy: userId,
            decidedAt: new Date(),
            refundId: row.id,
          })
          .where(
            and(
              eq(refundRequests.id, refundRequestId),
              eq(refundRequests.status, "pending"),
            ),
          )
          .returning({ id: refundRequests.id });
        if (!approved) {
          throw new Refused(fail("not_found", "Pending request not found", 404));
        }
        await enqueueWebhook(tx, {
          ...event,
          event: "refund.approved",
          data: { refundRequestId, ...facts },
        });
      }
      await enqueueWebhook(tx, {
        ...event,
        event: "payment.refunded",
        data: { ...facts, reason },
      });
      return row;
    });
  } catch (err) {
    if (err instanceof Refused) return err.result;
    if (isUniqueViolation(err)) return fail("duplicate", "Refund tx already recorded");
    throw err;
  }

  void recordAudit({
    organizationId,
    livemode,
    userId,
    apiKeyId: caller.apiKeyId,
    action: refundRequestId ? "refund_request.approved" : "payment.refunded",
    resourceType: refundRequestId ? "refund_request" : "payment",
    resourceId: refundRequestId ?? payment.id,
    details: { refundId: refund.id, amount, txHash },
    ipAddress: input.ipAddress,
  });
  return { ok: true, refund };
}
