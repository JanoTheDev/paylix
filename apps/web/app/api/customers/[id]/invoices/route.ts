import { invoices } from "@paylix/db/schema";
import { and, eq, type SQL } from "drizzle-orm";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { db } from "@/lib/db";
import { findCustomer } from "@/lib/find-customer";
import { orgScope } from "@/lib/org-scope";
import { listResponse, pageOf, readPage } from "../../../_shared/pagination";

export const GET = apiRoute<{ id: string }>(
  { allowKey: true },
  async (request, caller, { id }) => {
    const customer = await findCustomer(caller, id);
    if (!customer) return apiError("not_found", "Customer not found", 404);

    const scope = and(
      orgScope(invoices, caller),
      eq(invoices.customerId, customer.id),
    ) as SQL;
    const page = await readPage(request, invoices, scope, {
      by: invoices.issuedAt,
      fallback: 200,
    });
    if (!page.ok) return page.response;

    const rows = await db
      .select({
        id: invoices.id,
        number: invoices.number,
        totalCents: invoices.totalCents,
        subtotalCents: invoices.subtotalCents,
        taxCents: invoices.taxCents,
        taxLabel: invoices.taxLabel,
        currency: invoices.currency,
        issuedAt: invoices.issuedAt,
        emailStatus: invoices.emailStatus,
        hostedToken: invoices.hostedToken,
      })
      .from(invoices)
      .where(and(scope, page.value.where))
      .orderBy(...page.value.orderBy)
      .limit(page.value.limit + 1);

    const baseUrl = process.env.BETTER_AUTH_URL || "http://localhost:3000";
    const list = pageOf(rows, page.value);
    return listResponse(
      list.rows.map(({ hostedToken, ...row }) => ({
        ...row,
        hostedUrl: `${baseUrl}/i/${hostedToken}`,
        invoicePdfUrl: `${baseUrl}/i/${hostedToken}/pdf`,
        receiptPdfUrl: `${baseUrl}/i/${hostedToken}/receipt`,
      })),
      list.hasMore,
      "invoices",
    );
  },
);
