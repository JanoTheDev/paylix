import { WEBHOOK_EVENT_NAMES } from "@paylix/config/api-contract";
import { webhookDeliveries, webhooks } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { isUuid } from "@/app/api/_shared/pagination";
import { db } from "@/lib/db";
import { readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect, hasRole } from "@/lib/require-active-org";
import EndpointView from "./endpoint-view";

export default async function WebhookPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: SearchParams;
}) {
  const [ctx, { id }] = await Promise.all([getActiveOrgOrRedirect(), params]);
  if (!isUuid(id)) notFound();
  const [endpoint] = await db
    .select({
      id: webhooks.id,
      url: webhooks.url,
      events: webhooks.events,
      isActive: webhooks.isActive,
      createdAt: webhooks.createdAt,
    })
    .from(webhooks)
    .where(and(eq(webhooks.id, id), orgScope(webhooks, ctx)));
  if (!endpoint) notFound();

  const scope = eq(webhookDeliveries.webhookId, id);
  const list = await readListPage(`/webhooks/${id}`, searchParams, webhookDeliveries, scope);
  const status = webhookDeliveries.status.enumValues.find((s) => s === list.params.get("status"));
  const event = WEBHOOK_EVENT_NAMES.find((name) => name === list.params.get("event"));
  const found = await db
    .select({
      id: webhookDeliveries.id,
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
        list.page.where,
        status ? eq(webhookDeliveries.status, status) : undefined,
        event ? eq(webhookDeliveries.event, event) : undefined,
      ),
    )
    .orderBy(...list.page.orderBy)
    .limit(list.page.limit + 1);

  return (
    <EndpointView
      endpoint={endpoint}
      canManage={hasRole(ctx)}
      filtered={status !== undefined || event !== undefined}
      {...list.finish(found)}
    />
  );
}
