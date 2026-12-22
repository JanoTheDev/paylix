import { pgTable, uuid, text, integer, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organization } from "./auth";

export const emailOutbox = pgTable("email_outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").notNull(),
  // Says which mail this is, e.g. "payment-receipt:<payment id>"; a second insert is ignored.
  dedupeKey: text("dedupe_key").notNull(),
  // NULL for operator alerts.
  organizationId: text("organization_id").references(() => organization.id, { onDelete: "cascade" }),
  // NULL: the customer's address, looked up when the mail is sent.
  recipient: text("recipient"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  attempts: integer("attempts").notNull().default(0),
  // NULL once sent, skipped or given up.
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow(),
  // Held by the sender working on the row; free again once this has passed.
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastError: text("last_error"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("email_outbox_dedupe_idx").on(table.dedupeKey),
  index("email_outbox_due_idx").on(table.nextAttemptAt).where(sql`${table.nextAttemptAt} IS NOT NULL`),
  index("email_outbox_org_kind_idx").on(table.organizationId, table.kind, table.sentAt),
]);

export type EmailOutbox = typeof emailOutbox.$inferSelect;
export type NewEmailOutbox = typeof emailOutbox.$inferInsert;
