import { blocklistEntries } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { clientIp } from "../../_shared/client-ip";
import { isUuid } from "../../_shared/pagination";

export const DELETE = apiRoute<{ id: string }>(
  { allowKey: true, roles: PRIVILEGED_ROLES },
  async (request, caller, { id }) => {
    const [deleted] = isUuid(id)
      ? await db
          .delete(blocklistEntries)
          .where(and(eq(blocklistEntries.id, id), orgScope(blocklistEntries, caller)))
          .returning()
      : [];
    if (!deleted) return apiError("not_found", "Not found", 404);

    void recordAudit({
      organizationId: caller.organizationId,
      livemode: caller.livemode,
      userId: caller.userId,
      apiKeyId: caller.apiKeyId,
      action: "blocklist.entry_removed",
      resourceType: "blocklist_entry",
      resourceId: id,
      details: { type: deleted.type, value: deleted.value },
      ipAddress: clientIp(request),
    });
    return NextResponse.json({ success: true });
  },
);
