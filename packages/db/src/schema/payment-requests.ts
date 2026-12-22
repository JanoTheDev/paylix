import {
  pgTable,
  uuid,
  text,
  integer,
  numeric,
  boolean,
  timestamp,
  jsonb,
  pgEnum,
  index,
  uniqueIndex,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organization } from "./auth";
import { customers } from "./customers";
import { payments } from "./payments";
import { checkoutSessions } from "./checkout-sessions";

export const paymentRequestStatusEnum = pgEnum("payment_request_status", [
  "open",
  "paid",
  "void",
]);

/** Amounts are base-unit integers written as strings, so JSON keeps every digit. */
export type PaymentRequestLine = {
  description: string;
  quantity: number;
  unitAmount: string;
};

/** A bill a merchant sends to one customer, paid once through the normal checkout. */
export const paymentRequests = pgTable(
  "payment_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Only the hash is stored; the token itself is in the link the buyer gets.
    tokenHash: text("token_hash").notNull(),
    status: paymentRequestStatusEnum("status").notNull().default("open"),
    customerId: uuid("customer_id").references(() => customers.id, {
      onDelete: "set null",
    }),
    recipientName: text("recipient_name"),
    recipientEmail: text("recipient_email"),
    lines: jsonb("lines").$type<PaymentRequestLine[]>().notNull(),
    // Base units of the token. `amount` is what the buyer pays, tax included.
    subtotalAmount: numeric("subtotal_amount", { precision: 78, scale: 0, mode: "bigint" }).notNull(),
    taxAmount: numeric("tax_amount", { precision: 78, scale: 0, mode: "bigint" }),
    taxRateBps: integer("tax_rate_bps"),
    taxLabel: text("tax_label"),
    amount: numeric("amount", { precision: 78, scale: 0, mode: "bigint" }).notNull(),
    networkKey: text("network_key").notNull(),
    tokenSymbol: text("token_symbol").notNull(),
    note: text("note"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    remindersEnabled: boolean("reminders_enabled").notNull().default(true),
    // The latest attempt. Every attempt points back with payment_request_id.
    checkoutSessionId: uuid("checkout_session_id").references(
      (): AnyPgColumn => checkoutSessions.id,
      { onDelete: "set null" },
    ),
    paymentId: uuid("payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    createdBy: text("created_by"),
    livemode: boolean("livemode").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    dueReminderSentAt: timestamp("due_reminder_sent_at", { withTimezone: true }),
    overdueReminderSentAt: timestamp("overdue_reminder_sent_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("payment_requests_token_hash_idx").on(table.tokenHash),
    index("payment_requests_org_created_idx").on(
      table.organizationId,
      table.livemode,
      table.createdAt,
    ),
    index("payment_requests_customer_idx").on(table.customerId),
    // Reminder sweep: open requests by due date.
    index("payment_requests_due_idx").on(table.status, table.dueAt),
    // One payment settles one bill.
    uniqueIndex("payment_requests_payment_idx").on(table.paymentId),
    check("payment_requests_amount_positive", sql`${table.amount} > 0`),
  ],
);

export type PaymentRequest = typeof paymentRequests.$inferSelect;
export type NewPaymentRequest = typeof paymentRequests.$inferInsert;
