import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { pdfResponse, refuseManyPdfs } from "@/app/i/pdf-response";
import { invoices, invoiceLineItems } from "@paylix/db/schema";
import { renderToBuffer } from "@react-pdf/renderer";
import { InvoicePdfDocument } from "@/components/invoice/pdf-document";

interface Ctx {
  params: Promise<{ token: string }>;
}

export async function GET(request: Request, ctx: Ctx) {
  const refused = await refuseManyPdfs(request);
  if (refused) return refused;
  const { token } = await ctx.params;
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.hostedToken, token))
    .limit(1);
  if (!invoice) {
    return new Response("Not found", { status: 404 });
  }
  const lineItems = await db
    .select()
    .from(invoiceLineItems)
    .where(eq(invoiceLineItems.invoiceId, invoice.id));

  const buffer = await renderToBuffer(
    InvoicePdfDocument({ invoice, lineItems }),
  );

  return pdfResponse(buffer, invoice.number);
}
