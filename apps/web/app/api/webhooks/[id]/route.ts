import { db } from "@/lib/db";
import { NextResponse } from "next/server";
import { webhooks } from "@paylix/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { validateWebhookUrl } from "@paylix/db/url-safety";
import { updateWebhookSchema } from "@/lib/api-schemas/webhooks";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { recordAudit } from "@/lib/audit";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { clientIp } from "../../_shared/client-ip";
import { confirmIdentity } from "../../_shared/confirm-identity";
import { readJsonBody, parseWith } from "../../_shared/http";
import { isUuid } from "../../_shared/pagination";

export const GET = apiRoute<{ id: string }>({ allowKey: true }, async (_request, ctx, { id }) => {
  const { organizationId, livemode } = ctx;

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
});

// Repointing an existing endpoint redirects the org's whole event stream.
export const PATCH = apiRoute<{ id: string }>({ allowKey: true, roles: PRIVILEGED_ROLES }, async (request, ctx, { id }) => {
  const { organizationId, userId, apiKeyId, livemode } = ctx;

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
    const moves = await db.$count(
      webhooks,
      and(eq(webhooks.id, id), orgScope(webhooks, { organizationId, livemode }), ne(webhooks.url, data.url)),
    );
    const denied = moves > 0 && (await confirmIdentity(request, ctx.session, body.data));
    if (denied) return denied;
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
});

export const DELETE = apiRoute<{ id: string }>({ allowKey: true, roles: PRIVILEGED_ROLES }, async (request, ctx, { id }) => {
  const { organizationId, userId, apiKeyId, livemode } = ctx;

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
});
