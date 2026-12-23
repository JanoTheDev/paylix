import { limitVisitor } from "@/app/api/_shared/client-ip";

/** Null when this visitor may have another file made; each one takes real work. */
export async function refuseManyPdfs(request: Request): Promise<Response | null> {
  const { ok } = await limitVisitor("invoice-pdf", request, 30);
  return ok ? null : new Response("Too many requests. Wait a minute and try again.", { status: 429 });
}

export function pdfResponse(file: Uint8Array, name: string): Response {
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": "application/pdf",
      // The merchant chooses the start of the number, and a header takes no letter outside Latin-1.
      "Content-Disposition": `inline; filename="${name.replace(/[^\w.-]+/g, "-")}.pdf"`,
      "Cache-Control": "private, max-age=60",
    },
  });
}
