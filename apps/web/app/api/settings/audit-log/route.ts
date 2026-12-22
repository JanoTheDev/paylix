import { NextResponse } from "next/server";
import { and, eq, gte, ilike, lte, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { apiKeys, auditLogs, user } from "@paylix/db/schema";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { pageOf, readPage } from "../../_shared/pagination";

export async function GET(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, livemode } = ctx;

  const url = new URL(request.url);
  const scope = orgScope(auditLogs, { organizationId, livemode });
  const page = await readPage(request, auditLogs, scope, { max: 200, fallback: 50 });
  if (!page.ok) return page.response;
  const filters: (SQL | undefined)[] = [scope, page.value.where];

  const action = url.searchParams.get("action");
  if (action) filters.push(eq(auditLogs.action, action));

  const resourceType = url.searchParams.get("resourceType");
  if (resourceType) filters.push(eq(auditLogs.resourceType, resourceType));

  const resourceId = url.searchParams.get("resourceId");
  if (resourceId) filters.push(eq(auditLogs.resourceId, resourceId));

  const userId = url.searchParams.get("userId");
  if (userId) filters.push(eq(auditLogs.userId, userId));

  const from = url.searchParams.get("from");
  if (from) {
    const d = new Date(from);
    if (!Number.isNaN(d.getTime())) {
      filters.push(gte(auditLogs.createdAt, d));
    }
  }
  const to = url.searchParams.get("to");
  if (to) {
    const d = new Date(to);
    if (!Number.isNaN(d.getTime())) {
      filters.push(lte(auditLogs.createdAt, d));
    }
  }

  // Free-text search: matches resource_id prefix, user email, and
  // JSON-serialized details. Uses ilike; for large orgs a pg_trgm index
  // on details::text is recommended (migration pending).
  const q = url.searchParams.get("q");
  if (q) {
    const term = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const textMatch = or(
      ilike(auditLogs.resourceId, term),
      ilike(sql`${auditLogs.details}::text`, term),
      ilike(user.email, term),
      ilike(user.name, term),
    );
    if (textMatch) filters.push(textMatch);
  }

  // The older way to page, which can skip rows of the same moment.
  // `starting_after` with the id of the last row does not.
  const before = url.searchParams.get("before");
  if (before) {
    const d = new Date(before);
    if (!Number.isNaN(d.getTime())) {
      filters.push(lt(auditLogs.createdAt, d));
    }
  }

  const rows = await db
    .select({
      id: auditLogs.id,
      userId: auditLogs.userId,
      userName: user.name,
      userEmail: user.email,
      action: auditLogs.action,
      resourceType: auditLogs.resourceType,
      resourceId: auditLogs.resourceId,
      details: auditLogs.details,
      ipAddress: auditLogs.ipAddress,
      createdAt: auditLogs.createdAt,
      apiKeyName: apiKeys.name,
    })
    .from(auditLogs)
    .leftJoin(user, eq(auditLogs.userId, user.id))
    .leftJoin(
      apiKeys,
      and(
        eq(apiKeys.organizationId, organizationId),
        eq(sql`${apiKeys.id}::text`, sql`${auditLogs.details}->>'apiKeyId'`),
      ),
    )
    .where(and(...filters))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const { rows: logs, hasMore } = pageOf(rows, page.value);

  // For the filters on the page.
  const kinds = await db
    .selectDistinct({ action: auditLogs.action, resourceType: auditLogs.resourceType })
    .from(auditLogs)
    .where(scope);

  return NextResponse.json({
    logs: logs.map((l) => ({
      ...l,
      createdAt: l.createdAt instanceof Date ? l.createdAt.toISOString() : l.createdAt,
    })),
    has_more: hasMore,
    nextCursor: hasMore ? logs[logs.length - 1].createdAt.toISOString() : null,
    distinctActions: [...new Set(kinds.map((k) => k.action))].sort(),
    distinctResourceTypes: [...new Set(kinds.map((k) => k.resourceType))].sort(),
  });
}
