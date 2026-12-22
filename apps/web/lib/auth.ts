import * as schema from "@paylix/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { organization, twoFactor } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { accountEvents } from "./account-events";
import { appUrl, mailIsSetUp, sendAccountMail } from "./account-mail";
import { assertMaySignUp, homeTeam, limitPerAccount, rememberTeam } from "./account-rules";
import { CLIENT_IP_HEADER } from "./client-ip";
import { db } from "./db";
import { checkRateLimitAsync } from "./rate-limit";

const withMail = mailIsSetUp();

type Rule = { window: number; max: number };
/** Without an address everybody shares one limit, which must not lock them all out. */
const roomierWithoutAddress = (request: Request, rule: Rule): Rule =>
  request.headers.has(CLIENT_IP_HEADER) ? rule : { window: 10, max: 30 };

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL || "http://localhost:3000",
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
  }),
  emailAndPassword: {
    enabled: true,
    revokeSessionsOnPasswordReset: true,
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
      // Whoever opened the link reads this mailbox.
      onPasswordReset: async ({ user }) => {
        await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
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
        before: async (session) => ({
          data: { ...session, activeOrganizationId: await homeTeam(session.userId) },
        }),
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
      await limitPerAccount(ctx.path, ctx.body, ctx.headers?.get(CLIENT_IP_HEADER) ?? "");
      if (withMail && ctx.path === "/two-factor/enable") {
        // Else a stranger who registered somebody's address could lock them out of it.
        const session = await getSessionFromCtx(ctx);
        if (session && !session.user.emailVerified) {
          throw new APIError("FORBIDDEN", {
            code: "EMAIL_NOT_VERIFIED",
            message: "Confirm your email address first.",
          });
        }
      }
    }),
  },
  // It lists the secret ids of all invitations for an address, to anybody who registered it.
  disabledPaths: ["/organization/list-user-invitations"],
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
      invitationExpiresIn: 60 * 60 * 24 * 7,
      // Else whoever registers an invited address first gets into the team.
      // Without mail only the secret link leads to the invitation.
      requireEmailVerificationOnInvitation: withMail,
    }),
    twoFactor({ issuer: "Paylix" }),
    accountEvents,
  ],
});
