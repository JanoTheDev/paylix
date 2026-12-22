import { assertValidNetworkKey, getAvailableNetworks } from "@paylix/config/networks";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  merchantPayoutWallets,
  merchantProfiles,
  NOTIFICATION_KINDS,
  users,
} from "@paylix/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isUnavailableNetwork, UNAVAILABLE_NETWORK_MESSAGE } from "@/app/_lib/utxo-payments";
import { apiError } from "@/lib/api-error";
import { recordAudit } from "@/lib/audit";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { isServedNetwork } from "@/lib/deployment";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { type ActiveOrgContext, resolveActiveOrg } from "@/lib/require-active-org";
import { clientIp } from "../_shared/client-ip";
import { parseWith, readJsonBody } from "../_shared/http";
import { requireRole } from "../_shared/roles";

const ownColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  checkoutFieldDefaults: users.checkoutFieldDefaults,
};

async function loadTeam(organizationId: string) {
  const [[profile], wallets] = await Promise.all([
    db.select().from(merchantProfiles).where(eq(merchantProfiles.organizationId, organizationId)),
    db
      .select()
      .from(merchantPayoutWallets)
      .where(eq(merchantPayoutWallets.organizationId, organizationId)),
  ]);
  return { profile, wallets: new Map(wallets.map((w) => [w.networkKey, w])) };
}

export async function GET() {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, userId, livemode, role } = ctx;

  const [[user], { profile, wallets }] = await Promise.all([
    db.select(ownColumns).from(users).where(eq(users.id, userId)),
    loadTeam(organizationId),
  ]);
  if (!user) return apiError("not_found", "User not found", 404);

  const fields = user.checkoutFieldDefaults;
  return NextResponse.json({
    ...user,
    role,
    livemode,
    walletAddress: profile?.defaultPayoutWallet ?? null,
    checkoutFieldDefaults: {
      firstName: fields?.firstName ?? false,
      lastName: fields?.lastName ?? false,
      email: fields?.email ?? false,
      phone: fields?.phone ?? false,
    },
    networks: getAvailableNetworks()
      .filter((n) => isServedNetwork(n.key, livemode))
      .map((n) => {
        const row = wallets.get(n.key);
        return {
          networkKey: n.key,
          chainName: n.chainName,
          displayLabel: n.displayLabel,
          enabled: row?.enabled ?? false,
          usesDefault: !row?.walletAddress,
          overrideAddress: row?.walletAddress ?? null,
        };
      }),
    businessProfile: {
      legalName: profile?.legalName ?? "",
      addressLine1: profile?.addressLine1 ?? "",
      addressLine2: profile?.addressLine2 ?? null,
      city: profile?.city ?? "",
      postalCode: profile?.postalCode ?? "",
      country: profile?.country ?? "",
      taxId: profile?.taxId ?? null,
      supportEmail: profile?.supportEmail ?? "",
      logoUrl: profile?.logoUrl ?? null,
      invoicePrefix: profile?.invoicePrefix ?? "INV-",
      invoiceFooter: profile?.invoiceFooter ?? null,
    },
    notificationsEnabled: profile?.notificationsEnabled ?? true,
    notificationPreferences: {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      ...profile?.notificationPreferences,
    },
  });
}

const bounded = (max: number) => z.string().trim().max(max);

const payoutAddress = z
  .string()
  .trim()
  .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid wallet address. It must start with 0x and be 42 characters.")
  .refine((v) => !/^0x0{40}$/.test(v), "The zero address belongs to nobody: money sent there is lost.");

const settingsSchema = z.object({
  name: bounded(200).min(1).optional(),
  // Empty means: no default wallet.
  walletAddress: z.union([bounded(0).transform(() => null), payoutAddress]).optional(),
  checkoutFieldDefaults: z
    .object({
      firstName: z.boolean().default(false),
      lastName: z.boolean().default(false),
      email: z.boolean().default(false),
      phone: z.boolean().default(false),
    })
    .optional(),
  networks: z
    .array(
      z.object({
        networkKey: bounded(64).min(1),
        enabled: z.boolean(),
        // Null or empty means: use the default. Left out: keep what is set.
        overrideAddress: z
          .union([z.null(), bounded(0).transform(() => null), payoutAddress])
          .optional(),
      }),
    )
    .max(64)
    .optional(),
  businessProfile: z
    .object({
      legalName: bounded(200).optional(),
      addressLine1: bounded(200).optional(),
      addressLine2: bounded(200).nullish(),
      city: bounded(120).optional(),
      postalCode: bounded(32).optional(),
      country: bounded(2).toUpperCase().optional(),
      taxId: bounded(64).nullish(),
      supportEmail: bounded(254).optional(),
      // It is shown on invoices: never `javascript:` or a data: document.
      logoUrl: bounded(2048)
        .refine(
          (v) => v === "" || v.startsWith("/uploads/") || /^https:\/\//i.test(v),
          "logoUrl must be an https URL or an uploaded /uploads/... path",
        )
        .nullish(),
      invoicePrefix: bounded(16)
        .transform((v) => v || "INV-")
        .optional(),
      invoiceFooter: bounded(2000).nullish(),
    })
    .optional(),
  notificationsEnabled: z.boolean().optional(),
  notificationPreferences: z.record(z.string(), z.boolean()).optional(),
  /** Asked for when money would go to another address. */
  currentPassword: z.string().max(128).optional(),
});
type Settings = z.infer<typeof settingsSchema>;

export async function PATCH(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId, userId, livemode } = ctx;

  const rawBody = await readJsonBody(request);
  if (!rawBody.ok) return rawBody.response;
  const parsed = parseWith(settingsSchema, rawBody.data);
  if (!parsed.ok) return parsed.response;
  const { name, checkoutFieldDefaults, currentPassword, ...team } = parsed.data;

  const own = { ...(name && { name }), ...(checkoutFieldDefaults && { checkoutFieldDefaults }) };
  const changesTeam = Object.values(team).some((v) => v !== undefined);
  if (!changesTeam && Object.keys(own).length === 0) {
    return apiError("invalid_request", "No valid fields to update", 400);
  }

  let moved: PayoutChange | null = null;
  if (changesTeam) {
    const role = await requireRole(ctx);
    if (!role.ok) return role.response;
    const checked = await checkPayout(organizationId, livemode, team);
    if (!checked.ok) return checked.response;
    moved = checked.moved;
    const denied = moved && (await confirmIdentity(request, ctx, currentPassword));
    if (denied) return denied;
  }

  const user = await db.transaction(async (tx) => {
    if (changesTeam) {
      const { businessProfile, notificationsEnabled, notificationPreferences, walletAddress } = team;
      await tx.insert(merchantProfiles).values({ organizationId }).onConflictDoNothing();
      const preferences = Object.fromEntries(
        NOTIFICATION_KINDS.filter((kind) => notificationPreferences?.[kind] !== undefined).map(
          (kind) => [kind, notificationPreferences?.[kind]],
        ),
      );
      await tx
        .update(merchantProfiles)
        .set({
          // Drizzle leaves a column alone when its value is undefined.
          ...businessProfile,
          notificationsEnabled,
          defaultPayoutWallet: walletAddress,
          ...(notificationPreferences && {
            // Merged in the database: two switches at once must both hold.
            notificationPreferences: sql`${merchantProfiles.notificationPreferences} || ${JSON.stringify(preferences)}::jsonb`,
          }),
          updatedAt: new Date(),
        })
        .where(eq(merchantProfiles.organizationId, organizationId));

      for (const { networkKey, enabled, overrideAddress } of team.networks ?? []) {
        if (!isServedNetwork(networkKey, livemode)) {
          // Only switching off gets this far, and there may be nothing to do.
          await tx
            .update(merchantPayoutWallets)
            .set({ enabled })
            .where(
              and(
                eq(merchantPayoutWallets.organizationId, organizationId),
                eq(merchantPayoutWallets.networkKey, networkKey),
              ),
            );
          continue;
        }
        await tx
          .insert(merchantPayoutWallets)
          .values({ organizationId, networkKey, enabled, walletAddress: overrideAddress })
          .onConflictDoUpdate({
            target: [merchantPayoutWallets.organizationId, merchantPayoutWallets.networkKey],
            set: { enabled, walletAddress: overrideAddress },
          });
      }
    }
    const [row] = Object.keys(own).length
      ? await tx.update(users).set(own).where(eq(users.id, userId)).returning(ownColumns)
      : await tx.select(ownColumns).from(users).where(eq(users.id, userId));
    return row;
  });

  const entry = { organizationId, userId, resourceType: "settings", ipAddress: clientIp(request), livemode };
  void recordAudit({
    ...entry,
    action: "settings.updated",
    details: {
      fields: Object.keys(parsed.data).filter((key) => key !== "currentPassword"),
      networks: team.networks,
      notificationsEnabled: team.notificationsEnabled,
      notificationPreferences: team.notificationPreferences,
    },
  });
  if (moved) void recordAudit({ ...entry, action: "payout_wallet.changed", details: { ...moved } });

  return NextResponse.json({ success: true, ...user });
}

type Change = { from: string | null; to: string | null };
type PayoutChange = { default?: Change; networks: Record<string, Change> };

/** Checks everything before anything is written, and says which addresses change. */
async function checkPayout(
  organizationId: string,
  livemode: boolean,
  { walletAddress, networks }: Pick<Settings, "walletAddress" | "networks">,
): Promise<{ ok: true; moved: PayoutChange | null } | { ok: false; response: NextResponse }> {
  const refuse = (...error: Parameters<typeof apiError>) =>
    ({ ok: false, response: apiError(...error) }) as const;
  if (walletAddress === undefined && !networks) return { ok: true, moved: null };

  const { profile, wallets } = await loadTeam(organizationId);
  const change = (from: string | null | undefined, to: string | null | undefined): Change | null =>
    to === undefined || (from ?? "").toLowerCase() === (to ?? "").toLowerCase()
      ? null
      : { from: from || null, to };

  const byDefault = change(profile?.defaultPayoutWallet, walletAddress);
  const teamDefault = walletAddress === undefined ? profile?.defaultPayoutWallet : walletAddress;
  const moved: PayoutChange = { ...(byDefault && { default: byDefault }), networks: {} };

  for (const { networkKey, enabled, overrideAddress } of networks ?? []) {
    const known = wallets.get(networkKey)?.walletAddress;
    if (enabled) {
      if (isUnavailableNetwork(networkKey)) {
        return refuse("network_unavailable", UNAVAILABLE_NETWORK_MESSAGE, 409);
      }
      try {
        assertValidNetworkKey(networkKey);
      } catch {
        return refuse("invalid_network_key", "Unknown network", 400);
      }
      if (!isServedNetwork(networkKey, livemode)) {
        return refuse("network_unavailable", `This server does not take payments on ${networkKey}.`, 409);
      }
      if (!(overrideAddress === undefined ? known : overrideAddress) && !teamDefault) {
        return refuse(
          "payout_wallet_required",
          "Set a payout wallet before you switch this network on.",
          400,
        );
      }
    }
    const changed = isServedNetwork(networkKey, livemode) && change(known, overrideAddress);
    if (changed) moved.networks[networkKey] = changed;
  }
  return { ok: true, moved: byDefault || Object.keys(moved.networks).length > 0 ? moved : null };
}

const FRESH_SIGN_IN_MS = 15 * 60 * 1000;

/** A borrowed or stolen session must not be enough to send the money elsewhere. */
async function confirmIdentity(
  request: Request,
  { session, userId }: ActiveOrgContext,
  password: string | undefined,
): Promise<NextResponse | null> {
  if (Date.now() - new Date(session.session.createdAt).getTime() < FRESH_SIGN_IN_MS) return null;
  if (!password) {
    return apiError("password_required", "Enter your password to change where payments go.", 403);
  }
  const limit = await checkRateLimitAsync(`confirm-password:${userId}`, 5, 15 * 60_000);
  if (!limit.ok) {
    return apiError("rate_limited", "Too many wrong passwords. Try again in 15 minutes.", 429);
  }
  try {
    await auth.api.verifyPassword({ body: { password }, headers: request.headers });
    return null;
  } catch {
    return apiError("wrong_password", "This password is not correct.", 403);
  }
}
