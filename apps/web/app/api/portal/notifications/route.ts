import {
  CUSTOMER_NOTIFICATION_CATEGORIES,
  customerNotificationPreferences,
} from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { db } from "@/lib/db";
import { requirePortalCustomer } from "@/lib/portal-auth";
import { parseWith, readJsonBody } from "../../_shared/http";

const patchSchema = z.object({
  customerId: z.string(),
  token: z.string().optional(),
  category: z.enum(CUSTOMER_NOTIFICATION_CATEGORIES),
  optedIn: z.boolean(),
});

export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const portal = await requirePortalCustomer(request, params);
  if (!portal.ok) return portal.response;
  const rows = await db
    .select()
    .from(customerNotificationPreferences)
    .where(eq(customerNotificationPreferences.customerId, portal.customer.id));
  const optedIn = new Map(rows.map((row) => [row.category, row.optedIn]));
  return NextResponse.json(
    CUSTOMER_NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      optedIn: optedIn.get(category) ?? true,
    })),
  );
}

export async function PATCH(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(patchSchema, body.data);
  if (!parsed.ok) return parsed.response;
  const portal = await requirePortalCustomer(request, parsed.data);
  if (!portal.ok) return portal.response;

  const { category, optedIn } = parsed.data;
  await db
    .insert(customerNotificationPreferences)
    .values({ customerId: portal.customer.id, category, optedIn })
    .onConflictDoUpdate({
      target: [
        customerNotificationPreferences.customerId,
        customerNotificationPreferences.category,
      ],
      set: { optedIn },
    });
  return NextResponse.json({ success: true, category, optedIn });
}
