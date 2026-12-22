import { blocklistEntries } from "@paylix/db/schema";
import { and } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { addBlocklistEntrySchema } from "@/lib/api-schemas/blocklist";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { normalizeEmail } from "@/lib/email-normalize";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { clientIp } from "../_shared/client-ip";
import { parseJsonBody, parseWith } from "../_shared/http";
import { listResponse, pageOf, readPage } from "../_shared/pagination";

function canonicalize(
  type: "wallet" | "email" | "country",
  value: string,
): string {
  const trimmed = value.trim();
  if (type === "wallet") return trimmed.toLowerCase();
  if (type === "country") return trimmed.toUpperCase();
  // email: full address → normalize; domain-only stays as-is lowercased
  const lower = trimmed.toLowerCase();
  if (!lower.includes("@")) return lower;
  return normalizeEmail(lower);
}

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(blocklistEntries, caller);
  // The dashboard page asks without a limit and has no paging of its own.
  const page = await readPage(request, blocklistEntries, scope, { fallback: 1000 });
  if (!page.ok) return page.response;

  const rows = await db
    .select()
    .from(blocklistEntries)
    .where(and(scope, page.value.where))
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const list = pageOf(rows, page.value);
  return listResponse(list.rows, list.hasMore);
});

export const POST = apiRoute(
  { allowKey: true, roles: PRIVILEGED_ROLES },
  (request, caller) =>
    withIdempotency(request, caller, async (rawBody) => {
      const body = parseJsonBody(rawBody);
      if (!body.ok) return body.response;
      const parsed = parseWith(addBlocklistEntrySchema, body.data);
      if (!parsed.ok) return parsed.response;

      const { type } = parsed.data;
      const value = canonicalize(type, parsed.data.value);
      if (type === "country" && !/^[A-Z]{2}$/.test(value)) {
        return apiError("validation_failed", "country must be a 2-letter ISO code");
      }
      if (type === "wallet" && !/^0x[0-9a-f]{40}$/.test(value)) {
        return apiError("validation_failed", "wallet must be a 0x-prefixed address");
      }

      const [row] = await db
        .insert(blocklistEntries)
        .values({
          organizationId: caller.organizationId,
          livemode: caller.livemode,
          type,
          value,
          reason: parsed.data.reason ?? null,
          createdBy: caller.userId,
        })
        .onConflictDoNothing({
          target: [
            blocklistEntries.organizationId,
            blocklistEntries.type,
            blocklistEntries.value,
            blocklistEntries.livemode,
          ],
        })
        .returning();
      if (!row) return apiError("duplicate", "This value is already on the blocklist", 409);

      void recordAudit({
        organizationId: caller.organizationId,
        livemode: caller.livemode,
        userId: caller.userId,
        apiKeyId: caller.apiKeyId,
        action: "blocklist.entry_added",
        resourceType: "blocklist_entry",
        resourceId: row.id,
        details: { type, value },
        ipAddress: clientIp(request),
      });
      return NextResponse.json(row, { status: 201 });
    }),
);
