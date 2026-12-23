import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { pdfResponse, refuseManyPdfs } from "@/app/i/pdf-response";
import { invoices, payments } from "@paylix/db/schema";
import { renderToBuffer } from "@react-pdf/renderer";
import { ReceiptPdfDocument } from "@/components/invoice/receipt-pdf-document";
import { NETWORKS, type NetworkKey } from "@paylix/config/networks";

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

  const [payment] = await db
    .select({
      txHash: payments.txHash,
      fromAddress: payments.fromAddress,
      toAddress: payments.toAddress,
      chain: payments.chain,
      token: payments.token,
      createdAt: payments.createdAt,
    })
    .from(payments)
    .where(eq(payments.id, invoice.paymentId))
    .limit(1);

  if (!payment) {
    return new Response("Payment not found", { status: 404 });
  }

  const network = NETWORKS[payment.chain as NetworkKey];
  const blockExplorer = network?.blockExplorer ?? "https://basescan.org";

  const buffer = await renderToBuffer(
    ReceiptPdfDocument({
      invoice,
      payment,
      blockExplorer,
    }),
  );

  return pdfResponse(buffer, `receipt-${invoice.number}`);
}
