import * as schema from "@paylix/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { organization, twoFactor } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { accountEvents } from "./account-events";
import { appUrl, mailIsSetUp, sendAccountMail } from "./account-mail";
import {
  assertMaySignUp,
  countPasswordTry,
  endResetLinks,
  givesPower,
  homeTeam,
  isFresh,
  limitPerAccount,
  openInvitation,
  passwordWasRight,
  rememberTeam,
} from "./account-rules";
import { CLIENT_IP_HEADER } from "./client-ip";
import { db } from "./db";
import { checkRateLimitAsync } from "./rate-limit";

const withMail = mailIsSetUp();

type Rule = { window: number; max: number };
/** Without an address everybody shares one limit, which must not lock them all out. */
const roomierWithoutAddress = (request: Request, rule: Rule): Rule =>
  request.headers.has(CLIENT_IP_HEADER) ? rule : { window: 10, max: 30 };

/** Library routes for somebody signed in that check the password, and fail when it is wrong. */
const TAKES_PASSWORD =
  /^\/(change-password|verify-password|two-factor\/(enable|disable|generate-backup-codes|get-totp-uri))$/;
const NEEDS_CONFIRMED_ADDRESS = ["/two-factor/enable", "/organization/invite-member"];

export const auth = betterAuth({
  logger: {
    // It logs addresses out of requests as they came. A line break in one would
    // let a stranger write lines of their own.
    log: (level, message, ...args) =>
      console[level](
        ...[`[auth] ${message}`, ...args].map((part) =>
          typeof part === "string" ? part.replace(/\p{Cc}+/gu, " ") : part,
        ),
      ),
  },
  baseURL: process.env.BETTER_AUTH_URL || "http://localhost:3000",
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
  }),
  emailAndPassword: {
    enabled: true,
    revokeSessionsOnPasswordReset: true,
    onPasswordReset: async ({ user }) => {
      await endResetLinks(user.id);
      // Whoever opened a mailed link reads this mailbox.
      if (withMail) {
        await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
      }
    },
    // Without a mail server the operator makes the link, see packages/db/scripts/reset-link.mjs.
    ...(withMail && {
      // Not awaited: the time a mail takes would tell whether the account exists.
      sendResetPassword: async ({ user, token }) => {
        void sendAccountMail(user.email, {
          heading: "Choose a new password for Paylix",
          text: "Somebody asked for a new password for your Paylix account.",
          button: "Choose a new password",
          url: appUrl(`/reset-password?token=${token}`),
          note: "This link works once, for one hour. If this was not you, you can ignore this mail: your password stays the same.",
        });
      },
    }),
  },
  ...(withMail && {
    emailVerification: {
      sendOnSignUp: true,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, url }) => {
        void sendAccountMail(user.email, {
          heading: "Confirm your email address",
          text: "Confirm that this address is yours to finish setting up your Paylix account.",
          button: "Confirm address",
          url,
          note: "This link works for one day. If you did not create this account, do not open it.",
        });
      },
    },
  }),
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user, ctx) => {
          await assertMaySignUp(user.email, ctx?.body?.callbackURL);
        },
      },
    },
    session: {
      create: {
        before: async (session, ctx) => {
          // Two-step login copies the session it replaces; a new password only knows it.
          const replaced = ctx?.path === "/change-password" ? ctx.context.session?.session : session;
          const current = (replaced as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId;
          return { data: { ...session, activeOrganizationId: await homeTeam(session.userId, current) } };
        },
      },
      update: {
        after: async (session) => {
          const team = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
          if (team) await rememberTeam(session.userId, team);
        },
      },
    },
  },
  rateLimit: {
    // Redis when it is set up, so that several servers count together.
    customStorage: {
      consume: async (key: string, rule: Rule) => {
        const { ok, retryAfterMs } = await checkRateLimitAsync(`auth:${key}`, rule.max, rule.window * 1000);
        return { allowed: ok, retryAfter: ok ? null : Math.ceil((retryAfterMs ?? 0) / 1000) };
      },
    } as never,
    customRules: {
      "/sign-in/*": roomierWithoutAddress,
      "/sign-up/*": roomierWithoutAddress,
      // Each one can send a mail to a stranger.
      "/organization/invite-member": { window: 60 * 60, max: 60 },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const { path, body } = ctx;
      await limitPerAccount(path, body, ctx.headers?.get(CLIENT_IP_HEADER) ?? "");
      if (path === "/organization/accept-invitation" && !(await openInvitation(String(body?.invitationId)))) {
        throw new APIError("BAD_REQUEST", {
          code: "INVITATION_NOT_FOUND",
          message: "This invitation cannot be used any more. Ask for a new one.",
        });
      }

      const power = givesPower(path, body);
      const takesPassword = TAKES_PASSWORD.test(path);
      if (!power && !takesPassword && !NEEDS_CONFIRMED_ADDRESS.includes(path)) return;
      const session = await getSessionFromCtx(ctx);
      if (!session) return; // The route itself refuses.

      // Else a stranger who registered somebody's address could lock them out of
      // it, or have us mail invitations in their name.
      if (withMail && NEEDS_CONFIRMED_ADDRESS.includes(path) && !session.user.emailVerified) {
        throw new APIError("FORBIDDEN", {
          code: "EMAIL_NOT_VERIFIED",
          message: "Confirm your email address first.",
        });
      }
      if (takesPassword) await countPasswordTry(session.user.id);
      if (power && !isFresh(session.session)) {
        const password = body?.currentPassword;
        if (typeof password !== "string" || !password) {
          throw new APIError("FORBIDDEN", {
            code: "password_required",
            message: "Enter your password to do this.",
          });
        }
        await countPasswordTry(session.user.id);
        await ctx.context.password.checkPassword(session.user.id, { ...ctx, body: { password } }).catch(() => {
          throw new APIError("FORBIDDEN", { code: "wrong_password", message: "This password is not correct." });
        });
        await passwordWasRight(session.user.id);
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (!TAKES_PASSWORD.test(ctx.path) || ctx.context.returned instanceof Error) return;
      const session = ctx.context.newSession ?? (await getSessionFromCtx(ctx));
      if (!session) return;
      await passwordWasRight(session.user.id);
      if (ctx.path === "/change-password") await endResetLinks(session.user.id);
    }),
  },
  // They list the secret ids of invitations: to anybody who registered the address,
  // or to an old stolen session. Our own team route knows what to leave out.
  disabledPaths: [
    "/organization/list-user-invitations",
    "/organization/list-invitations",
    "/organization/get-full-organization",
  ],
  advanced: {
    // Set by the auth route, which drops any value the client sent.
    ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    // Explicit, not inherited from a framework default: the middleware CSRF
    // check and SameSite are the two layers protecting cookie-authenticated
    // dashboard writes. "lax" keeps top-level GET navigations working while
    // blocking cross-site POSTs from carrying the session.
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    },
  },
  plugins: [
    organization({
      allowUserToCreateOrganization: true,
      creatorRole: "owner",
      // What the server pays for is limited per team, so teams are too. True refuses.
      organizationLimit: async ({ id }) => !(await checkRateLimitAsync(`new-team:${id}`, 10, 86_400_000)).ok,
      invitationExpiresIn: 60 * 60 * 24 * 7,
      // Else whoever registers an invited address first gets into the team.
      // Without mail only the secret link leads to the invitation.
      requireEmailVerificationOnInvitation: withMail,
      // Else one that does not work any more would keep its address from being invited.
      cancelPendingInvitationsOnReInvite: true,
    }),
    twoFactor({ issuer: "Paylix" }),
    accountEvents,
  ],
});
