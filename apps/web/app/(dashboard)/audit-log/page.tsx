import { apiKeys, auditLogs, user } from "@paylix/db/schema";
import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { contains, readListPage, type SearchParams } from "@/lib/list-page";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import AuditLogView from "./audit-log-view";

/** Who is in the team belongs to "Team" as well. */
const TEAM = ["team", "member", "invitation"];

export default async function AuditLogPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getActiveOrgOrRedirect();
  const scope = orgScope(auditLogs, ctx);
  const list = await readListPage("/audit-log", searchParams, auditLogs, scope);
  const like = contains(list.q);
  const action = list.params.get("action");
  const about = list.params.get("about");
  // The id of an invitation is its link: whoever has it can join.
  const resourceId = sql<string | null>`case when ${auditLogs.resourceType} = 'invitation' then null else ${auditLogs.resourceId} end`;
  const [found, actions] = await Promise.all([
    db
      .select({
        id: auditLogs.id,
        userId: auditLogs.userId,
        userName: user.name,
        userEmail: user.email,
        action: auditLogs.action,
        resourceType: auditLogs.resourceType,
        resourceId,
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
          eq(apiKeys.organizationId, ctx.organizationId),
          eq(sql`${apiKeys.id}::text`, sql`${auditLogs.details}->>'apiKeyId'`),
        ),
      )
      .where(
        and(
          scope,
          list.page.where,
          action ? eq(auditLogs.action, action) : undefined,
          about ? inArray(auditLogs.resourceType, about === "team" ? TEAM : [about]) : undefined,
          list.q
            ? or(
                ilike(resourceId, like),
                ilike(sql`${auditLogs.details}::text`, like),
                ilike(user.email, like),
                ilike(user.name, like),
                ilike(apiKeys.name, like),
              )
            : undefined,
        ),
      )
      .orderBy(...list.page.orderBy)
      .limit(list.page.limit + 1),
    db
      .selectDistinct({ action: auditLogs.action })
      .from(auditLogs)
      .where(scope)
      .orderBy(asc(auditLogs.action)),
  ]);
  return (
    <AuditLogView
      {...list.finish(found)}
      actions={actions.map((row) => row.action)}
      filtered={["q", "action", "about", "from", "to"].some((name) => list.params.has(name))}
    />
  );
}
