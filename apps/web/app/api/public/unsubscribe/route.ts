import {
  type CustomerNotificationCategory,
  customerNotificationPreferences,
  customers,
} from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { verifyUnsubscribeToken } from "@/lib/portal-tokens";

/** What each category covers, in the words of the pages below. */
const CATEGORIES: Record<CustomerNotificationCategory, string> = {
  marketing: "marketing mails",
  trial_reminders: "reminders before a trial ends or a subscription renews",
  abandonment: "reminders about unfinished checkouts",
  receipts: "payment receipts",
};

function page(title: string, text: string, form?: { token: string; button: string; undo?: boolean }) {
  const body = form
    ? `<form method="POST" action="/api/public/unsubscribe?token=${encodeURIComponent(form.token)}${
        form.undo ? "&action=resubscribe" : ""
      }"><button type="submit">${form.button}</button></form>`
    : "";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font-family:system-ui,sans-serif;max-width:480px;margin:80px auto;padding:24px}
h1{font-size:18px}p{opacity:.7;font-size:14px;line-height:1.6}
button{background:#06d6a0;color:#07070a;border:0;border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer}
</style></head><body><h1>${title}</h1><p>${text}</p>${body}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

function read(request: Request) {
  const params = new URL(request.url).searchParams;
  const token = params.get("token") ?? "";
  const found = verifyUnsubscribeToken(token, Object.keys(CATEGORIES));
  if (!found) return null;
  const category = found.category as CustomerNotificationCategory;
  return { token, customerId: found.customerId, category, resubscribe: params.get("action") === "resubscribe" };
}

const invalid = () => new Response("This link is not valid.", { status: 400 });

/** Changes nothing: mail scanners open every link before the reader does. */
export async function GET(request: Request) {
  const link = read(request);
  if (!link) return invalid();
  return page(
    "Unsubscribe?",
    `You will no longer get ${CATEGORIES[link.category]} from this merchant.`,
    { token: link.token, button: "Unsubscribe" },
  );
}

/** The button above, and the unsubscribe button of mail programs (RFC 8058). */
export async function POST(request: Request) {
  const link = read(request);
  if (!link) return invalid();
  const { customerId, category, resubscribe } = link;
  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.id, customerId));
  if (customer) {
    await db
      .insert(customerNotificationPreferences)
      .values({ customerId, category, optedIn: resubscribe })
      .onConflictDoUpdate({
        target: [
          customerNotificationPreferences.customerId,
          customerNotificationPreferences.category,
        ],
        set: { optedIn: resubscribe, updatedAt: new Date() },
      });
  }
  return resubscribe
    ? page("You're subscribed again", `You will get ${CATEGORIES[category]} from this merchant.`)
    : page(
        "You've been unsubscribed",
        `You will no longer get ${CATEGORIES[category]} from this merchant.`,
        { token: link.token, button: "Undo", undo: true },
      );
}
