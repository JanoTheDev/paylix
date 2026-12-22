import { createElement } from "react";
import { customers, invoices } from "@paylix/db/schema";
import { sendMail } from "@paylix/mailer";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { InvoiceEmail } from "@/emails/invoice-email";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { isUuid } from "../../../_shared/pagination";

const HOUR_MS = 60 * 60 * 1000;
const PER_INVOICE = 3;
const PER_TEAM = 50;

export const POST = apiRoute<{ id: string }>({}, async (_request, caller, { id }) => {
  const [found] = isUuid(id)
    ? await db
        .select({ invoice: invoices, customerDeletedAt: customers.deletedAt })
        .from(invoices)
        .innerJoin(customers, eq(customers.id, invoices.customerId))
        .where(and(eq(invoices.id, id), orgScope(invoices, caller)))
        .limit(1)
    : [];
  if (!found) return apiError("not_found", "Invoice not found", 404);
  const { invoice } = found;
  // The invoice keeps the address for the books, not for new mail.
  if (!invoice.customerEmail || found.customerDeletedAt) {
    return apiError("missing_email", "Customer has no email address", 400);
  }

  for (const [bucket, limit] of [
    [`invoice-resend:${invoice.id}`, PER_INVOICE],
    [`invoice-resend-team:${caller.organizationId}`, PER_TEAM],
  ] as const) {
    const rl = await checkRateLimitAsync(bucket, limit, HOUR_MS);
    if (!rl.ok) {
      const seconds = String(Math.max(1, Math.ceil((rl.retryAfterMs ?? HOUR_MS) / 1000)));
      return NextResponse.json(
        {
          error: {
            code: "rate_limited",
            message: "This invoice was sent several times already. Try again later.",
          },
        },
        { status: 429, headers: { "Retry-After": seconds } },
      );
    }
  }

  const baseUrl = process.env.BETTER_AUTH_URL || "http://localhost:3000";
  const result = await sendMail({
    to: invoice.customerEmail,
    // Never the merchant's own address: nobody checked that it is theirs, and
    // mail servers refuse a sender this server may not use.
    from: process.env.INVOICE_FROM_EMAIL || process.env.MAIL_FROM || "invoices@paylix.local",
    ...(invoice.merchantSupportEmail ? { replyTo: invoice.merchantSupportEmail } : {}),
    subject: `Invoice ${invoice.number} from ${invoice.merchantLegalName || "your merchant"}`,
    react: createElement(InvoiceEmail, {
      invoiceNumber: invoice.number,
      merchantName: invoice.merchantLegalName,
      totalCents: invoice.totalCents,
      currency: invoice.currency,
      hostedUrl: `${baseUrl}/i/${invoice.hostedToken}`,
    }),
  });

  await db
    .update(invoices)
    .set(
      result.ok
        ? { emailStatus: "sent", emailSentAt: new Date(), emailError: null }
        : { emailStatus: "failed", emailError: result.error ?? "unknown" },
    )
    .where(eq(invoices.id, invoice.id));

  return NextResponse.json(
    result.ok ? { ok: true } : { ok: false, error: "The mail could not be sent. Try again later." },
  );
});
