import { createElement } from "react";
import { createDb, type Database } from "@paylix/db/client";
import { customers, invoices } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, eq, sql } from "drizzle-orm";
import { appUrl } from "../app-url";
import { config } from "../config";
import { InvoiceEmail } from "../emails/invoice-email";
import { loadEmailBranding } from "../emails/load-branding";
import { isNotificationEnabled } from "../emails/notifications-enabled";
import { enqueueEmail, registerEmailKind } from "../emails/outbox";

const db = createDb(config.databaseUrl);

export interface SendInvoiceEmailArgs {
  invoiceId: string;
  organizationId: string;
  livemode: boolean;
}

/** Written to the outbox, at most once. Resolves when it is stored, not sent. */
export function sendInvoiceEmail(
  args: SendInvoiceEmailArgs,
  tx: Pick<Database, "insert"> = db,
): Promise<void> {
  return enqueueEmail(tx, {
    kind: "invoice",
    dedupeKey: `invoice:${args.invoiceId}`,
    organizationId: args.organizationId,
    data: { invoiceId: args.invoiceId },
  });
}

/** Invoices whose mail was never asked for because the process stopped in between. */
export async function collectInvoices(): Promise<void> {
  await db.execute(sql`
    INSERT INTO email_outbox (kind, dedupe_key, organization_id, data)
    SELECT 'invoice', 'invoice:' || id, organization_id, jsonb_build_object('invoiceId', id)
    FROM invoices
    WHERE email_status = 'pending' AND created_at > now() - interval '3 days'
    ON CONFLICT (dedupe_key) DO NOTHING`);
}

registerEmailKind("invoice", {
  async prepare(row) {
    const [found] = await db
      .select({ invoice: invoices, customerDeletedAt: customers.deletedAt })
      .from(invoices)
      .innerJoin(customers, eq(customers.id, invoices.customerId))
      .where(eq(invoices.id, String(row.data.invoiceId)));
    if (!found) return { skip: "invoice is gone" };
    const { invoice } = found;
    if (invoice.emailStatus !== "pending") return { skip: "already handled" };
    if (!(await isNotificationEnabled(invoice.organizationId, "invoice"))) {
      return { skip: "invoice notifications disabled by merchant" };
    }
    // The invoice keeps the address for the books, not for new mail.
    if (!invoice.customerEmail || found.customerDeletedAt) return { skip: "no customer email" };
    return {
      mail: {
        to: invoice.customerEmail,
        replyTo: invoice.merchantSupportEmail,
        subject: `Invoice ${invoice.number} from ${invoice.merchantLegalName || "your merchant"}`,
        body: createElement(InvoiceEmail, {
          invoiceNumber: invoice.number,
          merchantName: invoice.merchantLegalName,
          totalCents: invoice.totalCents,
          currency: invoice.currency,
          hostedUrl: appUrl(`/i/${invoice.hostedToken}`),
          branding: await loadEmailBranding(invoice.organizationId),
        }),
      },
    };
  },
  async settled(tx, row, outcome) {
    const [invoice] = await tx
      .update(invoices)
      .set(
        outcome.status === "sent"
          ? { emailStatus: "sent", emailSentAt: new Date(), emailError: null }
          : { emailStatus: outcome.status, emailError: outcome.reason },
      )
      // Sent again by hand in the meantime: that answer counts.
      .where(
        and(eq(invoices.id, String(row.data.invoiceId)), eq(invoices.emailStatus, "pending")),
      )
      .returning();
    if (!invoice || outcome.status === "skipped") return;
    await enqueueWebhook(tx, {
      organizationId: invoice.organizationId,
      livemode: invoice.livemode,
      event: outcome.status === "sent" ? "invoice.email_sent" : "invoice.email_failed",
      data: {
        invoiceId: invoice.id,
        number: invoice.number,
        ...(outcome.status === "failed" ? { error: outcome.reason } : {}),
      },
    });
  },
});
