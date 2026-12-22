import { NextResponse } from "next/server";
import { and, eq, getTableColumns } from "drizzle-orm";
import { paymentLinks } from "@paylix/db/schema";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { updatePaymentLinkSchema } from "@/lib/api-schemas/payment-links";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { type Ctx, orgScope } from "@/lib/org-scope";
import { MAX_INT32, paidThroughLink, paymentLinkUrl } from "@/lib/payment-links";
import { clientIp } from "../../_shared/client-ip";
import { readJsonBody } from "../../_shared/http";
import { isUuid } from "../../_shared/pagination";

type Params = { id: string };

const notFound = () => apiError("not_found", "Not found", 404);

const ownLink = (id: string, caller: Ctx) =>
  and(eq(paymentLinks.id, id), orgScope(paymentLinks, caller));

async function readLink(id: string, caller: Ctx) {
  const [row] = await db
    .select({ ...getTableColumns(paymentLinks), redemptionCount: paidThroughLink })
    .from(paymentLinks)
    .where(ownLink(id, caller))
    .limit(1);
  return row ? NextResponse.json({ ...row, url: paymentLinkUrl(row.id) }) : notFound();
}

export const GET = apiRoute<Params>({ allowKey: true }, async (_request, caller, { id }) =>
  isUuid(id) ? readLink(id, caller) : notFound(),
);

export const PATCH = apiRoute<Params>({ allowKey: true }, async (request, caller, { id }) => {
  if (!isUuid(id)) return notFound();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = updatePaymentLinkSchema.safeParse(body.data);
  if (!parsed.success) {
    return apiError(
      "validation_failed",
      parsed.error.issues.map((i) => i.message).join("; "),
    );
  }
  if ((parsed.data.maxRedemptions ?? 0) > MAX_INT32) {
    return apiError("validation_failed", "maxRedemptions is too large");
  }
  const patch = Object.fromEntries(
    Object.entries(parsed.data).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(patch).length === 0) {
    return apiError("invalid_request", "No valid fields to update");
  }

  const [updated] = await db
    .update(paymentLinks)
    .set(patch)
    .where(ownLink(id, caller))
    .returning({ id: paymentLinks.id });
  if (!updated) return notFound();

  void recordAudit({
    organizationId: caller.organizationId,
    userId: caller.userId,
    apiKeyId: caller.apiKeyId,
    action: "payment_link.updated",
    resourceType: "payment_link",
    resourceId: id,
    details: patch,
    ipAddress: clientIp(request),
    livemode: caller.livemode,
  });
  return readLink(id, caller);
});

export const DELETE = apiRoute<Params>({ allowKey: true }, async (request, caller, { id }) => {
  if (!isUuid(id)) return notFound();
  const [updated] = await db
    .update(paymentLinks)
    .set({ isActive: false })
    .where(ownLink(id, caller))
    .returning({ id: paymentLinks.id });
  if (!updated) return notFound();

  void recordAudit({
    organizationId: caller.organizationId,
    userId: caller.userId,
    apiKeyId: caller.apiKeyId,
    action: "payment_link.archived",
    resourceType: "payment_link",
    resourceId: id,
    ipAddress: clientIp(request),
    livemode: caller.livemode,
  });
  return NextResponse.json({ success: true });
});
