import { pgTable, uuid, text, boolean, timestamp, index } from "drizzle-orm/pg-core";
import { organization } from "./auth";

export const webhooks = pgTable("webhooks", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  // The secret before the last rotation. Deliveries are signed with both until
  // it expires, so a receiver can switch without missing events.
  previousSecret: text("previous_secret"),
  previousSecretExpiresAt: timestamp("previous_secret_expires_at", { withTimezone: true }),
  // When the team was last told this endpoint is failing; cleared on success.
  failureNotifiedAt: timestamp("failure_notified_at", { withTimezone: true }),
  events: text("events").array().notNull(),
  isActive: boolean("is_active").notNull().default(true),
  livemode: boolean("livemode").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("webhooks_org_idx").on(table.organizationId),
]);

export type Webhook = typeof webhooks.$inferSelect;
export type NewWebhook = typeof webhooks.$inferInsert;
