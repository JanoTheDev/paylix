import { invoiceLineItems, invoices } from "@paylix/db/schema";
import { and, eq, getTableColumns } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { isUuid } from "../../_shared/pagination";

// The mail server's own words can name the operator's servers.
const { emailError: _mailError, ...shown } = getTableColumns(invoices);

export const GET = apiRoute<{ id: string }>(
  { allowKey: true },
  async (_request, caller, { id }) => {
    const [invoice] = isUuid(id)
      ? await db
          .select(shown)
          .from(invoices)
          .where(and(eq(invoices.id, id), orgScope(invoices, caller)))
          .limit(1)
      : [];
    if (!invoice) return apiError("not_found", "Invoice not found", 404);
    const lineItems = await db
      .select()
      .from(invoiceLineItems)
      .where(eq(invoiceLineItems.invoiceId, invoice.id));
    return NextResponse.json({ invoice, lineItems });
  },
);
