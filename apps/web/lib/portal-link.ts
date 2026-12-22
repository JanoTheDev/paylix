import { customers, organization, subscriptions } from "@paylix/db/schema";
import { renderString, sendMail } from "@paylix/mailer";
import { and, desc, eq, exists, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "./db";
import { signPortalToken } from "./portal-tokens";
import { safeMessage } from "./relayer";

/** Values are escaped by renderString: shop names are typed by strangers. */
const page = (count: number) =>
  `<!doctype html><html><head><meta charset="utf-8" /></head><body style="margin:0;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;color:#334155;"><p>Here you can see your payments, change how you pay, or cancel.</p>${Array.from(
    { length: count },
    (_, i) =>
      `<p style="margin:24px 0;"><a href="{{url${i}}}" style="display:inline-block;background:#06d6a0;color:#07070a;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;">Open your account at {{shop${i}}}</a></p>`,
  ).join("")}<p style="color:#64748b;">The link works for 24 hours. If you did not ask for it, you can ignore this mail.</p></body></html>`;

/** More shops than one person has at one server, and still one mail. */
const MAX_SHOPS = 10;

export function portalUrl(customerId: string): string {
  const base = process.env.BETTER_AUTH_URL || "http://localhost:3000";
  return `${base}/portal/${customerId}?token=${signPortalToken(customerId)}`;
}

const hasSubscription = (which?: SQL) =>
  exists(
    db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(and(eq(subscriptions.customerId, customers.id), which)),
  );

/**
 * Mails a sign-in link to the address on file. Who asks never learns whether
 * there is such a customer, so this has no answer and throws nothing.
 */
export async function mailPortalLinks(who: { customerId: string } | { email: string }): Promise<void> {
  try {
    const match: SQL =
      "customerId" in who
        ? eq(customers.id, who.customerId)
        : sql`lower(${customers.email}) = ${who.email.toLowerCase()}`;
    const found = await db
      .select({ id: customers.id, email: customers.email, shop: organization.name })
      .from(customers)
      .innerJoin(organization, eq(organization.id, customers.organizationId))
      .where(
        and(
          match,
          // A deleted customer who is still charged has to be able to cancel.
          or(
            isNull(customers.deletedAt),
            hasSubscription(notInArray(subscriptions.status, ["cancelled", "expired"])),
          ),
          "email" in who ? hasSubscription() : undefined,
        ),
      )
      .orderBy(desc(customers.createdAt))
      .limit(MAX_SHOPS);
    const to = found[0]?.email;
    if (!to) return;

    const links = found.map(({ id, shop }) => ({ shop, url: portalUrl(id) }));
    const result = await sendMail({
      to,
      from: process.env.MAIL_FROM || process.env.INVOICE_FROM_EMAIL || "Paylix <noreply@paylix.dev>",
      subject: `Your sign-in link for ${links.length === 1 ? links[0].shop : "your subscriptions"}`,
      html: renderString(
        page(links.length),
        Object.fromEntries(
          links.flatMap(({ shop, url }, i) => [
            [`shop${i}`, shop],
            [`url${i}`, url],
          ]),
        ),
      ),
      text: `Here you can see your payments, change how you pay, or cancel.\n\n${links.map(({ shop, url }) => `${shop}: ${url}`).join("\n\n")}\n\nThe link works for 24 hours. If you did not ask for it, you can ignore this mail.\n`,
    });
    if (!result.ok) console.error("[portal] sign-in mail not sent:", safeMessage(result.error));
  } catch (err) {
    console.error("[portal] sign-in mail failed:", safeMessage(err));
  }
}
