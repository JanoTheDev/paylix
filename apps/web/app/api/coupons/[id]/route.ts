import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { coupons } from "@paylix/db/schema";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { clientIp } from "../../_shared/client-ip";
import { isUuid } from "../../_shared/pagination";

export const DELETE = apiRoute<{ id: string }>(
  { allowKey: true },
  async (request, caller, { id }) => {
    if (!isUuid(id)) return apiError("not_found", "Not found", 404);
    const [updated] = await db
      .update(coupons)
      .set({ isActive: false })
      .where(and(eq(coupons.id, id), orgScope(coupons, caller)))
      .returning({ id: coupons.id });
    if (!updated) return apiError("not_found", "Not found", 404);

    void recordAudit({
      organizationId: caller.organizationId,
      userId: caller.userId,
      apiKeyId: caller.apiKeyId,
      action: "coupon.archived",
      resourceType: "coupon",
      resourceId: id,
      ipAddress: clientIp(request),
      livemode: caller.livemode,
    });
    return NextResponse.json({ success: true });
  },
);
