import { webhooks } from "@paylix/db/schema";
import { desc } from "drizzle-orm";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect, hasRole } from "@/lib/require-active-org";
import WebhooksView from "./webhooks-view";

export default async function WebhooksPage() {
  const ctx = await getActiveOrgOrRedirect();
  // Not paged: a team has at most 20 endpoints per mode.
  const rows = await db
    .select({
      id: webhooks.id,
      url: webhooks.url,
      events: webhooks.events,
      isActive: webhooks.isActive,
      createdAt: webhooks.createdAt,
    })
    .from(webhooks)
    .where(orgScope(webhooks, ctx))
    .orderBy(desc(webhooks.createdAt), desc(webhooks.id));
  return <WebhooksView rows={rows} canManage={hasRole(ctx)} />;
}
