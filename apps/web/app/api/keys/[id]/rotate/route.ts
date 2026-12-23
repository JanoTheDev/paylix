import { db } from "@/lib/db";
import { NextResponse } from "next/server";
import { apiKeys } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { orgScope } from "@/lib/org-scope";
import { recordAudit } from "@/lib/audit";
import { apiError } from "@/lib/api-error";
import {
  API_KEY_GRACE_SECONDS,
  generateApiKey,
  type ApiKeyGrace,
} from "@/lib/api-key-utils";
import { withIdempotency } from "@/lib/idempotency";
import { clientIp } from "../../../_shared/client-ip";
import { confirmIdentity } from "../../../_shared/confirm-identity";
import { parseJsonBody, parseWith } from "../../../_shared/http";
import { isUuid } from "../../../_shared/pagination";
import { requireRole } from "../../../_shared/roles";

const rotateSchema = z.object({
  grace: z.enum(["none", "24h", "7d"]),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, userId, livemode } = ctx;

  // Rotating a key invalidates the merchant's existing credential.
  const role = await requireRole(ctx);
  if (!role.ok) return role.response;

  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Not found", 404);

  const rotate = async (rawBody: string) => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(rotateSchema, body.data);
    if (!parsed.ok) return parsed.response;
    const denied = await confirmIdentity(request, ctx.session, body.data);
    if (denied) return denied;
    const grace: ApiKeyGrace = parsed.data.grace;
    const graceSeconds = API_KEY_GRACE_SECONDS[grace];

    const [existing] = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.id, id), orgScope(apiKeys, { organizationId, livemode })));
    if (!existing) return apiError("not_found", "Not found", 404);
    if (!existing.isActive) {
      return apiError("invalid_state", "Cannot rotate a revoked key");
    }

    const network: "live" | "test" = existing.livemode ? "live" : "test";
    const { key, prefix, hash } = generateApiKey(existing.type, network);

    const now = new Date();
    // Grace "none" means the old hash is invalid immediately; use a past
    // expiresAt so verifyApiKeyHash rejects it even before the next sweep.
    const expiresAt =
      graceSeconds === 0 ? now : new Date(now.getTime() + graceSeconds * 1000);

    const [updated] = await db
      .update(apiKeys)
      .set({
        keyHash: hash,
        prefix,
        previousKeyHash: existing.keyHash,
        previousKeyPrefix: existing.prefix,
        rotatedAt: now,
        expiresAt,
      })
      // Of two people rotating at once, one would be handed a key that is
      // already replaced. A key revoked meanwhile stays revoked.
      .where(
        and(eq(apiKeys.id, id), eq(apiKeys.keyHash, existing.keyHash), eq(apiKeys.isActive, true)),
      )
      .returning();
    if (!updated) {
      return apiError("invalid_state", "This key was changed just now. Reload the page.", 409);
    }

    void recordAudit({
      organizationId,
      userId,
      action: "api_key.rotated",
      resourceType: "api_key",
      resourceId: id,
      details: { grace, expiresAt: expiresAt.toISOString() },
      ipAddress: clientIp(request),
      livemode,
    });

    return NextResponse.json({
      id: updated.id,
      key,
      prefix: updated.prefix,
      previousKeyPrefix: updated.previousKeyPrefix,
      rotatedAt: updated.rotatedAt,
      expiresAt: updated.expiresAt,
    });
  };
  return withIdempotency(request, { organizationId, livemode }, rotate, { secretResponse: true });
}
