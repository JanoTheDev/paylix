import { randomBytes } from "node:crypto";
import { webhooks } from "@paylix/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { PRIVILEGED_ROLES, resolveCaller } from "@/lib/require-active-org";
import { clientIp } from "../../../_shared/client-ip";
import { isUuid } from "../../../_shared/pagination";

/**
 * Replaces the secret. For 24 hours events are signed with the old one too, so
 * the receiver can switch without missing any.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await resolveCaller({ allowKey: true, roles: PRIVILEGED_ROLES });
  if (!ctx.ok) return ctx.response;
  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Webhook not found", 404);

  return withIdempotency(
    request,
    ctx,
    async () => {
      const [row] = await db
        .update(webhooks)
        .set({
          secret: `whsec_${randomBytes(32).toString("hex")}`,
          // Pressed twice, or the first answer was lost: the receiver still has
          // the oldest secret, so that one keeps working.
          previousSecret: sql`case when ${webhooks.previousSecretExpiresAt} > now() then ${webhooks.previousSecret} else ${webhooks.secret} end`,
          previousSecretExpiresAt: sql`now() + interval '24 hours'`,
        })
        .where(and(eq(webhooks.id, id), orgScope(webhooks, ctx)))
        .returning({
          id: webhooks.id,
          secret: webhooks.secret,
          previousSecretExpiresAt: webhooks.previousSecretExpiresAt,
        });
      if (!row) return apiError("not_found", "Webhook not found", 404);

      void recordAudit({
        organizationId: ctx.organizationId,
        livemode: ctx.livemode,
        userId: ctx.userId,
        apiKeyId: ctx.apiKeyId,
        action: "webhook.secret_rotated",
        resourceType: "webhook",
        resourceId: id,
        ipAddress: clientIp(request),
      });
      return NextResponse.json(row);
    },
    { secretResponse: true },
  );
}
