import type { BusinessProfile } from "@/components/settings/business-profile-section";
import type { PayoutNetwork } from "@/components/settings/payout-form";
import type { NotificationPreferences } from "@paylix/db/notification-kinds";
import { errorMessage } from "@/lib/error-message";
import type { OrgRole } from "@/lib/require-active-org";

export interface Settings {
  name: string;
  email: string;
  role: OrgRole;
  livemode: boolean;
  walletAddress: string | null;
  checkoutFieldDefaults: { firstName: boolean; lastName: boolean; email: boolean; phone: boolean };
  networks: PayoutNetwork[];
  businessProfile: BusinessProfile;
  notificationsEnabled: boolean;
  notificationPreferences: Partial<NotificationPreferences>;
}

/** Throws an error whose message can be shown. */
export async function loadSettings(): Promise<Settings> {
  const res = await fetch("/api/settings").catch((err: unknown) => {
    throw new Error(errorMessage(err, "Could not load your settings."));
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new Error(errorMessage(body, "Could not load your settings."));

  // Loaded apart: the table of networks is large, and few pages need it.
  const { NETWORKS, isTokenUsable } = await import("@paylix/config/networks");
  return {
    ...body,
    networks: body.networks.flatMap((n: Omit<PayoutNetwork, "environment" | "tokens">) => {
      const known = NETWORKS[n.networkKey as keyof typeof NETWORKS];
      if (!known) return [];
      const tokens = Object.values(known.tokens).map((t) => ({
        symbol: t.symbol,
        bridged: Boolean(t.bridged),
        usable: isTokenUsable(t),
      }));
      return [{ ...n, environment: known.environment, tokens }];
    }),
  };
}
