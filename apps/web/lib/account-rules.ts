import { invitation, member, organization, user } from "@paylix/db/schema";
import { APIError } from "better-auth/api";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { db } from "./db";
import { checkRateLimitAsync } from "./rate-limit";

/** The team a new session opens: the one used last, or else the first one joined. */
export async function homeTeam(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: member.organizationId })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.userId, userId))
    .orderBy(
      sql`${member.organizationId} is not distinct from ${user.lastOrganizationId} desc`,
      asc(member.createdAt),
    )
    .limit(1);
  return row?.id ?? null;
}

export async function rememberTeam(userId: string, organizationId: string): Promise<void> {
  await db
    .update(user)
    // Not a change the person made, so `updatedAt` stays.
    .set({ lastOrganizationId: organizationId, updatedAt: sql`${user.updatedAt}` })
    .where(
      and(
        eq(user.id, userId),
        sql`${user.lastOrganizationId} is distinct from ${organizationId}`,
        // The team may be deleted at this very moment.
        sql`exists (select 1 from ${organization} where ${organization.id} = ${organizationId})`,
      ),
    );
}

const signUpIsClosed = () => /^(1|true|yes)$/i.test(process.env.DISABLE_SIGNUP ?? "");

export const NO_SIGN_UP = "Registration is closed on this server. Ask for an invitation.";

/** An invitation nobody used yet, by the secret id in its link. */
export async function openInvitation(id: string) {
  const [row] = await db
    .select()
    .from(invitation)
    .where(
      and(
        eq(invitation.id, id),
        eq(invitation.status, "pending"),
        gt(invitation.expiresAt, new Date()),
      ),
    );
  return row ?? null;
}

/** On a server without open sign-up: the first account, or somebody with an invitation link. */
export async function assertMaySignUp(email: string, callbackURL: unknown): Promise<void> {
  if (!signUpIsClosed()) return;
  const [anybody] = await db.select({ id: user.id }).from(user).limit(1);
  if (!anybody) return;
  // Knowing the address is not enough: the link proves that the invitation arrived.
  const id = /^\/invite\/([\w-]+)$/.exec(String(callbackURL ?? ""))?.[1];
  const invited = id && (await openInvitation(id));
  if (invited && invited.email.toLowerCase() === email.toLowerCase()) return;
  throw new APIError("FORBIDDEN", { code: "SIGN_UP_CLOSED", message: NO_SIGN_UP });
}

const MINUTE = 60_000;

/**
 * Limits per account, next to the ones per address: many addresses together must
 * not guess one password, or fill one mailbox. One address runs into its own
 * limit first, so it cannot lock out the owner of the account.
 */
export async function limitPerAccount(
  path: string,
  body: Record<string, unknown> | undefined,
  ip: string,
): Promise<void> {
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  if (!email) return;
  const rules: [key: string, limit: number, windowMs: number][] =
    path === "/sign-in/email"
      ? [
          [`sign-in:${email}:${ip}`, 20, 15 * MINUTE],
          [`sign-in:${email}`, 200, 60 * MINUTE],
        ]
      : path === "/request-password-reset" || path === "/send-verification-email"
        ? [[`mail:${path}:${email}`, 5, 60 * MINUTE]]
        : [];
  for (const [key, limit, windowMs] of rules) {
    const { ok, retryAfterMs = 0 } = await checkRateLimitAsync(key, limit, windowMs);
    if (ok) continue;
    const minutes = Math.max(1, Math.ceil(retryAfterMs / MINUTE));
    throw new APIError("TOO_MANY_REQUESTS", {
      code: "TOO_MANY_ATTEMPTS",
      message: `Too many attempts for this account. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    });
  }
}
