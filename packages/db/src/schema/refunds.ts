import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  pgEnum,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organization } from "./auth";
import { payments } from "./payments";

export const refundStatusEnum = pgEnum("refund_status", [
  "pending",
  "confirmed",
  "failed",
]);

/**
 * Refund ledger. Paylix is non-custodial — the actual USDC movement is
 * a plain merchant-to-buyer ERC20 transfer executed by the merchant's
 * own wallet. The refund row here records the transfer for bookkeeping,
 * webhooks, and dashboard display.
 *
 * Merchant bears the full refund amount (including the 0.5% platform
 * fee paid on the original charge) — Paylix never returns fees.
 */
export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    reason: text("reason"),
    txHash: text("tx_hash").notNull(),
    // A tx hash is only unique *per chain*. `payments` already carries `chain`
    // and dedups on (chain, tx_hash); refunds had neither, so a legitimate
    // refund on chain B could be rejected for colliding with one on chain A,
    // and the dashboard could not tell which chain a refund settled on.
    // Always the parent payment's `chain`. No default: a forgotten value would
    // file the refund under the wrong chain.
    networkKey: text("network_key").notNull(),
    // Position of the transfer in the transaction, so one transaction can prove
    // several refunds but each transfer only one. NULL = recorded before this
    // column existed; the row then stands for the whole transaction. Negative =
    // a repeated proof found while adding this column, kept for review.
    logIndex: integer("log_index"),
    status: refundStatusEnum("status").notNull().default("pending"),
    createdBy: text("created_by"),
    livemode: boolean("livemode").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // One transfer proves one refund, per chain. NULLs never collide in the
    // first index, so rows without a log index get their own.
    uniqueIndex("refunds_network_tx_log_idx").on(
      table.networkKey,
      table.txHash,
      table.logIndex,
    ),
    uniqueIndex("refunds_network_tx_no_log_idx")
      .on(table.networkKey, table.txHash)
      .where(sql`log_index IS NULL`),
    // Otherwise the same hash in other letter case would count as a new proof.
    // Only 0x hashes: Solana signatures are case-sensitive.
    check(
      "refunds_tx_hash_lowercase",
      sql`${table.txHash} NOT LIKE '0x%' OR ${table.txHash} = lower(${table.txHash})`,
    ),
    index("refunds_payment_idx").on(table.paymentId),
    index("refunds_org_created_idx").on(table.organizationId, table.createdAt),
  ],
);

export type Refund = typeof refunds.$inferSelect;
export type NewRefund = typeof refunds.$inferInsert;
