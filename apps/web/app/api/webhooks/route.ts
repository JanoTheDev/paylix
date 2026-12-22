import { db } from "@/lib/db";
import { NextResponse } from "next/server";
import { webhooks } from "@paylix/db/schema";
import { and } from "drizzle-orm";
import { randomBytes } from "crypto";
import { validateWebhookUrl } from "@paylix/db/url-safety";
import { createWebhookSchema } from "@/lib/api-schemas/webhooks";
import { PRIVILEGED_ROLES, resolveCaller } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { recordAudit } from "@/lib/audit";
import { apiError } from "@/lib/api-error";
import { withIdempotency } from "@/lib/idempotency";
import { clientIp } from "../_shared/client-ip";
import { parseJsonBody, parseWith } from "../_shared/http";
import { listResponse, pageOf, readPage } from "../_shared/pagination";

export async function GET(request: Request) {
  const ctx = await resolveCaller({ allowKey: true });
  if (!ctx.ok) return ctx.response;
  const scope = orgScope(webhooks, ctx);
  const page = await readPage(request, webhooks, scope);
  if (!page.ok) return page.response;

  const found = await db
    .select({
      id: webhooks.id,
      organizationId: webhooks.organizationId,
      url: webhooks.url,
      events: webhooks.events,
      isActive: webhooks.isActive,
      createdAt: webhooks.createdAt,
      livemode: webhooks.livemode,
      // secret intentionally excluded — only returned once on creation.
    })
    .from(webhooks)
    .where(and(scope, page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);

  const { rows, hasMore } = pageOf(found, page.value);
  return listResponse(rows, hasMore);
}

export async function POST(request: Request) {
  // Registering an endpoint means receiving every payment event for the org
  // — customer emails, amounts, wallet addresses. Same blast radius as
  // minting an API key, so the same gate.
  const ctx = await resolveCaller({ allowKey: true, roles: PRIVILEGED_ROLES });
  if (!ctx.ok) return ctx.response;
  const { organizationId, userId, apiKeyId, livemode } = ctx;

  return withIdempotency(request, ctx, async (rawBody) => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(createWebhookSchema, body.data);
    if (!parsed.ok) return parsed.response;

    const { url, events } = parsed.data;

    const urlError = await validateWebhookUrl(url);
    if (urlError) {
      return apiError("invalid_url", urlError);
    }

    const secret = `whsec_${randomBytes(32).toString("hex")}`;

    const [row] = await db
      .insert(webhooks)
      .values({
        organizationId,
        livemode,
        url,
        secret,
        events,
      })
      // Without the fields of a rotation, which a new row does not have.
      .returning({
        id: webhooks.id,
        organizationId: webhooks.organizationId,
        url: webhooks.url,
        secret: webhooks.secret,
        events: webhooks.events,
        isActive: webhooks.isActive,
        livemode: webhooks.livemode,
        createdAt: webhooks.createdAt,
      });

    void recordAudit({
      organizationId,
      livemode,
      userId,
      apiKeyId,
      action: "webhook.created",
      resourceType: "webhook",
      resourceId: row.id,
      details: { url: row.url, events: row.events },
      ipAddress: clientIp(request),
    });

    return NextResponse.json(row, { status: 201 });
  }, { secretResponse: true });
}
