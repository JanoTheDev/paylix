import { db } from "@/lib/db";
import { NextResponse } from "next/server";
import { webhooks } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { validateWebhookUrl } from "@paylix/db/url-safety";
import { updateWebhookSchema } from "@/lib/api-schemas/webhooks";
import { PRIVILEGED_ROLES, resolveCaller } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { recordAudit } from "@/lib/audit";
import { apiError } from "@/lib/api-error";
import { clientIp } from "../../_shared/client-ip";
import { readJsonBody, parseWith } from "../../_shared/http";
import { isUuid } from "../../_shared/pagination";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await resolveCaller({ allowKey: true });
  if (!ctx.ok) return ctx.response;
  const { organizationId, livemode } = ctx;

  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Not found", 404);

  // Explicit projection — `.select()` returned `secret`, the HMAC key that
  // authenticates every webhook Paylix sends. The list endpoint and the
  // PATCH response already excluded it; this one didn't.
  const [row] = await db
    .select({
      id: webhooks.id,
      organizationId: webhooks.organizationId,
      url: webhooks.url,
      events: webhooks.events,
      isActive: webhooks.isActive,
      createdAt: webhooks.createdAt,
      livemode: webhooks.livemode,
      // secret intentionally excluded.
    })
    .from(webhooks)
    .where(and(eq(webhooks.id, id), orgScope(webhooks, { organizationId, livemode })));

  if (!row) {
    return apiError("not_found", "Not found", 404);
  }

  return NextResponse.json(row);
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // Repointing an existing endpoint redirects the org's whole event stream.
  const ctx = await resolveCaller({ allowKey: true, roles: PRIVILEGED_ROLES });
  if (!ctx.ok) return ctx.response;
  const { organizationId, userId, apiKeyId, livemode } = ctx;

  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Not found", 404);
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsedBody = parseWith(updateWebhookSchema, body.data);
  if (!parsedBody.ok) return parsedBody.response;

  const data = parsedBody.data;
  if (Object.keys(data).length === 0) {
    return apiError("validation_failed", "Send at least one of url, events, isActive", 400);
  }

  if (data.url) {
    const urlError = await validateWebhookUrl(data.url);
    if (urlError) {
      return apiError("invalid_url", urlError);
    }
  }

  const [updated] = await db
    .update(webhooks)
    .set(data)
    .where(and(eq(webhooks.id, id), orgScope(webhooks, { organizationId, livemode })))
    .returning({
      id: webhooks.id,
      organizationId: webhooks.organizationId,
      url: webhooks.url,
      events: webhooks.events,
      isActive: webhooks.isActive,
      createdAt: webhooks.createdAt,
      livemode: webhooks.livemode,
      // secret intentionally excluded.
    });

  if (!updated) {
    return apiError("not_found", "Not found", 404);
  }

  void recordAudit({
    organizationId,
    livemode,
    userId,
    apiKeyId,
    action: "webhook.updated",
    resourceType: "webhook",
    resourceId: id,
    ipAddress: clientIp(request),
  });

  return NextResponse.json(updated);
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await resolveCaller({ allowKey: true, roles: PRIVILEGED_ROLES });
  if (!ctx.ok) return ctx.response;
  const { organizationId, userId, apiKeyId, livemode } = ctx;

  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Not found", 404);

  const [deleted] = await db
    .delete(webhooks)
    .where(and(eq(webhooks.id, id), orgScope(webhooks, { organizationId, livemode })))
    .returning({ id: webhooks.id });

  if (!deleted) {
    return apiError("not_found", "Not found", 404);
  }

  void recordAudit({
    organizationId,
    livemode,
    userId,
    apiKeyId,
    action: "webhook.deleted",
    resourceType: "webhook",
    resourceId: id,
    ipAddress: clientIp(request),
  });

  return NextResponse.json({ success: true });
}
