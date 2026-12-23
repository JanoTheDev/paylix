import { invitation, member, organization, user, verification } from "@paylix/db/schema";
import { APIError, getIP } from "better-auth/api";
import { and, asc, eq, exists, gt, inArray, like, notLike, or, sql } from "drizzle-orm";
import { db } from "./db";
import { checkRateLimitAsync, resetRateLimit } from "./rate-limit";

/**
 * The team a new session opens: the one of the session it replaces, else the one
 * used last, else the first one joined.
 */
export async function homeTeam(userId: string, current?: string | null): Promise<string | null> {
  const [row] = await db
    .select({ id: member.organizationId })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.userId, userId))
    .orderBy(
      sql`${member.organizationId} is not distinct from ${current ?? null}::text desc`,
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

/**
 * Invitations that still work: not used, not too old, and whoever made them may
 * still invite to that role. Else a removed admin could come back with one.
 */
export const invitationWorks = () =>
  and(
    eq(invitation.status, "pending"),
    gt(invitation.expiresAt, new Date()),
    exists(
      db
        .select({ one: sql`1` })
        .from(member)
        .where(
          and(
            eq(member.organizationId, invitation.organizationId),
            eq(member.userId, invitation.inviterId),
            inArray(member.role, ["owner", "admin"]),
            or(eq(member.role, "owner"), notForOwners()),
          ),
        ),
    ),
  );

/** A role can be a list, such as "member,owner". */
export const notForOwners = () => notLike(sql`coalesce(${invitation.role}, '')`, "%owner%");

/** An invitation that still works, by the secret id in its link. */
export async function openInvitation(id: string) {
  const [row] = await db.select().from(invitation).where(and(eq(invitation.id, id), invitationWorks()));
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
 * not guess one password, or fill one mailbox. One network runs into its own
 * limit first, so it cannot lock out the owner of the account. Ten networks
 * together can, for an hour, and so can one where no address is known: the price
 * of a limit on guessing. Resetting the password still works then.
 */
export async function limitPerAccount(
  path: string,
  body: Record<string, unknown> | undefined,
  ip: string,
): Promise<void> {
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  if (!email) return;
  // Whoever has one IPv6 address has the 2^64 of its network, so those count as one.
  const network = ip && (getIP(new Headers({ "x-forwarded-for": ip }), {}) ?? ip);
  const rules: [key: string, limit: number, windowMs: number][] =
    path === "/sign-in/email"
      ? [
          // Without an address it would be one count for everybody.
          ...(network ? [[`sign-in:${email}:${network}`, 20, 15 * MINUTE] as [string, number, number]] : []),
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

/** Reset links are good for an hour. After a new password an older one must not work any more. */
export async function endResetLinks(userId: string): Promise<void> {
  await db
    .delete(verification)
    .where(and(like(verification.identifier, "reset-password:%"), eq(verification.value, userId)));
}

const FRESH_SIGN_IN_MS = 15 * MINUTE;
/** Just signed in, so the person is there. A borrowed or stolen session is older. */
export const isFresh = (session: { createdAt: Date | string }) =>
  Date.now() - new Date(session.createdAt).getTime() < FRESH_SIGN_IN_MS;

const passwordKey = (userId: string) => `confirm-password:${userId}`;

/**
 * Counts a try before the password is looked at, so that many at the same moment
 * cannot slip through. One count per person for every place that takes the
 * password of somebody signed in. `passwordWasRight` clears it.
 */
export async function countPasswordTry(userId: string): Promise<void> {
  const { ok } = await checkRateLimitAsync(passwordKey(userId), 5, 15 * MINUTE);
  if (ok) return;
  throw new APIError("TOO_MANY_REQUESTS", {
    code: "TOO_MANY_ATTEMPTS",
    message: "Too many wrong passwords. Try again in 15 minutes.",
  });
}
export const passwordWasRight = (userId: string) => resetRateLimit(passwordKey(userId));

/**
 * Whether a request gives somebody the rights to move the payout wallet, or ends
 * the team. With an old stolen session one could else invite oneself, and do it
 * from there.
 */
export function givesPower(path: string, body: Record<string, unknown> | undefined): boolean {
  if (path === "/organization/update-member-role" || path === "/organization/delete") return true;
  if (path !== "/organization/invite-member") return false;
  // `resend` renews an older invitation, whatever role that one has.
  return Boolean(body?.resend) || [body?.role].flat().some((role) => role !== "member");
}
