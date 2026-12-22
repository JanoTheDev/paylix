import { createHmac } from "node:crypto";
import { createDb } from "@paylix/db/client";
import {
  customerNotificationPreferences,
  type CustomerNotificationCategory,
} from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { appUrl } from "../app-url";
import { config } from "../config";

const db = createDb(config.databaseUrl);

/** No row means yes. The merchant's own switches are checked separately. */
export async function customerOptedIn(
  customerId: string,
  category: CustomerNotificationCategory,
): Promise<boolean> {
  const [row] = await db
    .select({ optedIn: customerNotificationPreferences.optedIn })
    .from(customerNotificationPreferences)
    .where(
      and(
        eq(customerNotificationPreferences.customerId, customerId),
        eq(customerNotificationPreferences.category, category),
      ),
    )
    .limit(1);
  return row?.optedIn ?? true;
}

const hmac = (secret: string, payload: string) =>
  createHmac("sha256", secret).update(payload).digest("hex");

/** The web app refuses shorter ones. */
const usable = (secret: string | undefined) => (secret && secret.length >= 32 ? secret : null);

/**
 * Links the web app accepts: the formats and secrets of
 * apps/web/lib/portal-tokens.ts, which a test compares with these. NULL when
 * the indexer was not given the secret; the mail then goes without the link.
 */
export function unsubscribeUrl(
  customerId: string,
  category: CustomerNotificationCategory,
): string | null {
  const secret = usable(process.env.PORTAL_TOKEN_SECRET || process.env.BETTER_AUTH_SECRET);
  if (!secret) return null;
  const payload = `${customerId}.${category}`;
  return appUrl(`/api/public/unsubscribe?token=${payload}.${hmac(secret, payload)}`);
}

const PORTAL_LINK_DAYS = 30;

export function portalUrl(customerId: string): string | null {
  const secret = usable(process.env.BETTER_AUTH_SECRET);
  if (!secret) return null;
  const payload = `${customerId}.${Date.now() + PORTAL_LINK_DAYS * 86_400_000}`;
  const token = Buffer.from(`${payload}.${hmac(secret, payload)}`).toString("base64url");
  return appUrl(`/portal/${customerId}?token=${token}`);
}
