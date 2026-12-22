import { webhookDeliveries, webhooks } from "@paylix/db/schema";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { resolveCaller } from "@/lib/require-active-org";
import { isUuid, listResponse, pageOf, readChoice, readPage } from "../_shared/pagination";

/** What was sent to an endpoint, or to all endpoints of the team, newest first. */
export async function listDeliveries(
  request: Request,
  webhookId: string | undefined,
): Promise<NextResponse> {
  const ctx = await resolveCaller({ allowKey: true });
  if (!ctx.ok) return ctx.response;

  if (webhookId && !isUuid(webhookId)) return apiError("not_found", "Webhook not found", 404);
  const endpoints = db
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(and(orgScope(webhooks, ctx), webhookId ? eq(webhooks.id, webhookId) : undefined));
  if (webhookId && (await endpoints).length === 0) {
    return apiError("not_found", "Webhook not found", 404);
  }

  const scope = and(
    inArray(webhookDeliveries.webhookId, endpoints),
    eq(webhookDeliveries.livemode, ctx.livemode),
  ) as SQL;
  const params = new URL(request.url).searchParams;
  const status = readChoice(params, "status", webhookDeliveries.status.enumValues);
  if (!status.ok) return status.response;
  const page = await readPage(request, webhookDeliveries, scope, { fallback: 50 });
  if (!page.ok) return page.response;
  const event = params.get("event");

  const found = await db
    .select({
      id: webhookDeliveries.id,
      webhookId: webhookDeliveries.webhookId,
      eventId: webhookDeliveries.eventId,
      event: webhookDeliveries.event,
      payload: webhookDeliveries.payload,
      status: webhookDeliveries.status,
      httpStatus: webhookDeliveries.httpStatus,
      responseBody: webhookDeliveries.responseBody,
      lastError: webhookDeliveries.lastError,
      attempts: webhookDeliveries.attempts,
      nextRetryAt: webhookDeliveries.nextRetryAt,
      createdAt: webhookDeliveries.createdAt,
    })
    .from(webhookDeliveries)
    .where(
      and(
        scope,
        page.value.where,
        status.value ? eq(webhookDeliveries.status, status.value) : undefined,
        event ? eq(webhookDeliveries.event, event) : undefined,
      ),
    )
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);

  const { rows, hasMore } = pageOf(found, page.value);
  return listResponse(rows, hasMore, "deliveries");
}
