import { eq } from "drizzle-orm";
import { createDb } from "@paylix/db/client";
import {
  merchantProfiles,
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationKind,
} from "@paylix/db/schema";
import { config } from "../config";

const db = createDb(config.databaseUrl);

/**
 * Whether the merchant wants this mail to go out: the master switch and the
 * switch of the kind. A team without a profile, or one saved before a kind
 * existed, gets the defaults.
 */
export async function isNotificationEnabled(
  organizationId: string,
  kind: NotificationKind,
): Promise<boolean> {
  const [row] = await db
    .select({
      enabled: merchantProfiles.notificationsEnabled,
      preferences: merchantProfiles.notificationPreferences,
    })
    .from(merchantProfiles)
    .where(eq(merchantProfiles.organizationId, organizationId))
    .limit(1);

  if (row && !row.enabled) return false;
  return row?.preferences?.[kind] ?? DEFAULT_NOTIFICATION_PREFERENCES[kind];
}
