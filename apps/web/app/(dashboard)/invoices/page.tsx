import { invoices } from "@paylix/db/schema";
import { and } from "drizzle-orm";
import { db } from "@/lib/db";
import { readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import { invoiceFilter } from "./filters";
import InvoicesView from "./invoices-view";

export default async function InvoicesPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(invoices, ctx);
  const list = await readListPage("/invoices", searchParams, invoices, scope, {
    by: invoices.issuedAt,
  });
  const found = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      customerName: invoices.customerName,
      customerEmail: invoices.customerEmail,
      taxCents: invoices.taxCents,
      totalCents: invoices.totalCents,
      currency: invoices.currency,
      issuedAt: invoices.issuedAt,
      emailStatus: invoices.emailStatus,
      hostedToken: invoices.hostedToken,
    })
    .from(invoices)
    .where(and(invoiceFilter(ctx, list.q), list.page.where))
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);
  return (
    <InvoicesView
      {...list.finish(found)}
      exportHref={list.fileHref("/api/invoices/export")}
      filtered={["q", "from", "to"].some((name) => list.params.has(name))}
    />
  );
}
