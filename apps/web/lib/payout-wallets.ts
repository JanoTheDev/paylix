import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { merchantPayoutWallets, merchantProfiles } from "@paylix/db/schema";

/** Its message is safe to show to the merchant. */
export class PayoutWalletError extends Error {}

/**
 * The wallet that receives a team's payments on a network: the network's own
 * address, or else the team's default wallet. It never depends on who asks, so
 * a member cannot receive the team's money.
 *
 * Throws PayoutWalletError when the network is off or no usable address is set.
 */
export async function resolvePayoutWallet({
  organizationId,
  networkKey,
}: {
  organizationId: string;
  networkKey: string;
}): Promise<`0x${string}`> {
  const [row] = await db
    .select({
      override: merchantPayoutWallets.walletAddress,
      teamDefault: merchantProfiles.defaultPayoutWallet,
    })
    .from(merchantPayoutWallets)
    .leftJoin(
      merchantProfiles,
      eq(merchantProfiles.organizationId, merchantPayoutWallets.organizationId),
    )
    .where(
      and(
        eq(merchantPayoutWallets.organizationId, organizationId),
        eq(merchantPayoutWallets.networkKey, networkKey),
        eq(merchantPayoutWallets.enabled, true),
      ),
    )
    .limit(1);

  if (!row) {
    throw new PayoutWalletError(
      `Network ${networkKey} is not enabled for this team. Enable it in Settings.`,
    );
  }

  const wallet = row.override || row.teamDefault;
  if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet) || /^0x0{40}$/.test(wallet)) {
    throw new PayoutWalletError(
      `No payout wallet is set for ${networkKey}. An owner or admin can set one in Settings.`,
    );
  }
  return wallet as `0x${string}`;
}
