import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { member, organization, user } from "@paylix/db/schema";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { hasBearer } from "@/lib/api-auth";
import { apiError } from "@/lib/api-error";
import { recordAudit } from "@/lib/audit";
import { getDashboardLivemode } from "@/lib/request-mode";
import { clientIp } from "../../_shared/client-ip";
import { confirmIdentity } from "../../_shared/confirm-identity";
import { readJsonBody } from "../../_shared/http";

// Typing the account email is the confirmation step — a stray POST from a
// CSRF-adjacent path or a mis-wired button can no longer hard-delete an
// account in one call.
const deleteSchema = z.object({
  confirmEmail: z.string().trim().max(254),
});

export async function POST(request: Request) {
  const requestHeaders = await headers();
  if (hasBearer(requestHeaders)) {
    return apiError("unauthorized", "This endpoint does not accept API keys", 401);
  }
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) {
    return apiError("unauthorized", "Not signed in", 401);
  }

  const rawBody = await readJsonBody(request);
  if (!rawBody.ok) return rawBody.response;
  const parsed = deleteSchema.safeParse(rawBody.data);
  if (
    !parsed.success ||
    parsed.data.confirmEmail.toLowerCase() !== session.user.email.toLowerCase()
  ) {
    return apiError(
      "confirmation_required",
      "Send { confirmEmail } matching your account email to confirm deletion.",
      400,
    );
  }

  const denied = await confirmIdentity(request, session, rawBody.data);
  if (denied) return denied;

  const userId = session.user.id;
  const teams = await db
    .select({ id: organization.id, name: organization.name, role: member.role })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId));
  const owned = teams.filter((t) => t.role === "owner");

  // A team without an owner has nobody who can reach its payout wallet or
  // delete it. The lock makes two owners who leave at once wait for each other.
  const alone = await db.transaction(async (tx) => {
    if (owned.length > 0) {
      const ids = owned.map((t) => t.id);
      await tx
        .select({ id: organization.id })
        .from(organization)
        .where(inArray(organization.id, ids))
        .orderBy(organization.id)
        .for("update");
      const others = await tx
        .select({ id: member.organizationId })
        .from(member)
        .where(
          and(
            inArray(member.organizationId, ids),
            eq(member.role, "owner"),
            ne(member.userId, userId),
          ),
        );
      const left = owned.filter((t) => !others.some((o) => o.id === t.id));
      if (left.length > 0) return left;
    }
    await tx.delete(user).where(eq(user.id, userId));
    return null;
  });
  if (alone) {
    return apiError(
      "sole_owner",
      `You are the only owner of ${alone.map((t) => `"${t.name}"`).join(", ")}. Make somebody else owner or delete the team first.`,
      409,
    );
  }

  const livemode = await getDashboardLivemode();
  for (const { id } of teams) {
    await recordAudit({
      organizationId: id,
      userId,
      action: "user.deleted",
      resourceType: "user",
      resourceId: userId,
      // The account is gone, so the log could not look the name up.
      details: { name: session.user.name },
      ipAddress: clientIp(request),
      livemode,
    });
  }

  return NextResponse.json({ ok: true });
}
