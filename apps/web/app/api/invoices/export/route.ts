import { and, desc, gte, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoices } from "@paylix/db/schema";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { invoiceFilter } from "@/app/(dashboard)/invoices/filters";
import { csvFilename, csvStream } from "@/lib/csv-response";
import { readDays, readSearch } from "@/lib/list-page";

export async function GET(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, livemode } = ctx;
  const params = new URL(request.url).searchParams;
  const { from, before } = readDays(params);

  const read = (last: { at: string; id: string } | null, limit: number) =>
    db
      .select({
        at: sql<string>`${invoices.issuedAt}::text`,
        id: invoices.id,
        number: invoices.number,
        issuedAt: invoices.issuedAt,
        customerName: invoices.customerName,
        customerEmail: invoices.customerEmail,
        customerCountry: invoices.customerCountry,
        customerTaxId: invoices.customerTaxId,
        currency: invoices.currency,
        subtotalCents: invoices.subtotalCents,
        taxCents: invoices.taxCents,
        totalCents: invoices.totalCents,
        taxLabel: invoices.taxLabel,
        taxRateBps: invoices.taxRateBps,
        reverseCharge: invoices.reverseCharge,
        emailStatus: invoices.emailStatus,
        emailSentAt: invoices.emailSentAt,
        paymentId: invoices.paymentId,
        hostedToken: invoices.hostedToken,
      })
      .from(invoices)
      .where(
        and(
          invoiceFilter({ organizationId, livemode }, readSearch(params)),
          from ? gte(invoices.issuedAt, from) : undefined,
          before ? lt(invoices.issuedAt, before) : undefined,
          // Postgres' own text of the time: a JavaScript date drops the microseconds.
          last
            ? sql`(${invoices.issuedAt}, ${invoices.id}) < (${last.at}::timestamptz, ${last.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(invoices.issuedAt), desc(invoices.id))
      .limit(limit);

  const header = [
    "id",
    "number",
    "issued_at",
    "customer_name",
    "customer_email",
    "customer_country",
    "customer_tax_id",
    "currency",
    "subtotal_cents",
    "tax_cents",
    "total_cents",
    "tax_label",
    "tax_rate_bps",
    "reverse_charge",
    "email_status",
    "email_sent_at",
    "payment_id",
    "hosted_token",
  ];

  return csvStream(csvFilename("invoices", livemode), header, read, (r) => [
    r.id,
    r.number,
    r.issuedAt,
    r.customerName,
    r.customerEmail,
    r.customerCountry,
    r.customerTaxId,
    r.currency,
    r.subtotalCents,
    r.taxCents,
    r.totalCents,
    r.taxLabel,
    r.taxRateBps,
    r.reverseCharge,
    r.emailStatus,
    r.emailSentAt,
    r.paymentId,
    r.hostedToken,
  ]);
}
