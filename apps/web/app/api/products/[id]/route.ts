import { productPrices, products } from "@paylix/db/schema";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { updateProductSchema } from "@/lib/api-schemas/products";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { type Ctx, orgScope } from "@/lib/org-scope";
import type { Caller } from "@/lib/require-active-org";
import { clientIp } from "../../_shared/client-ip";
import { parseWith, readJsonBody } from "../../_shared/http";
import { isUuid } from "../../_shared/pagination";
import { hasPaymentUnderWay } from "../../checkout/[id]/edit-session";
import { checkInterval, checkPrices, checkProduct, hasTrial, withPrices } from "../checks";

const notFound = () => apiError("not_found", "Not found", 404);

/** Hidden products that carry payment requests can be neither read nor changed here. */
const oneProduct = (id: string, scope: Ctx) =>
  and(eq(products.id, id), orgScope(products, scope), eq(products.isInternal, false)) as SQL;

const audit = (request: Request, caller: Caller, action: string, id: string, name: string) =>
  void recordAudit({
    organizationId: caller.organizationId,
    livemode: caller.livemode,
    userId: caller.userId,
    apiKeyId: caller.apiKeyId,
    action,
    resourceType: "product",
    resourceId: id,
    details: { name },
    ipAddress: clientIp(request),
  });

export const GET = apiRoute<{ id: string }>(
  { allowKey: true },
  async (_request, caller, { id }) => {
    if (!isUuid(id)) return notFound();
    const rows = await db.select().from(products).where(oneProduct(id, caller));
    if (rows.length === 0) return notFound();
    const [product] = await withPrices(rows, caller.livemode);
    return NextResponse.json(product);
  },
);

export const PATCH = apiRoute<{ id: string }>(
  { allowKey: true },
  async (request, caller, { id }) => {
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = parseWith(updateProductSchema, body.data);
    if (!parsed.ok) return parsed.response;
    if (!isUuid(id)) return notFound();
    const { prices, ...data } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(products)
        .where(oneProduct(id, caller))
        .for("update");
      if (!existing) return notFound();

      const sent = Object.fromEntries(
        Object.entries(data).filter(([, value]) => value !== undefined),
      ) as Partial<typeof products.$inferInsert>;
      const next = { ...existing, ...sent };
      if (next.type === "one_time") next.billingInterval = null;

      const activePrices =
        prices ??
        (await tx
          .select()
          .from(productPrices)
          .where(and(eq(productPrices.productId, id), eq(productPrices.isActive, true))));
      // Untouched prices only matter when the product now has a trial they
      // cannot be used with; an old price must not block a new name.
      const pricesMatter = prices || (hasTrial(next) && !hasTrial(existing));
      const refused =
        checkProduct(next) ??
        // An old product can still get a new name.
        (next.billingInterval !== existing.billingInterval
          ? checkInterval(next.billingInterval, existing.livemode)
          : null) ??
        (pricesMatter ? checkPrices(activePrices, next, existing.livemode) : null);
      if (refused) return refused;
      // The buyer signed the old terms, and the payment is matched against them.
      const newTerms =
        next.type !== existing.type || next.billingInterval !== existing.billingInterval;
      if (newTerms && (await hasPaymentUnderWay(tx, id))) {
        return apiError(
          "relay_in_flight",
          "A payment for this product is being confirmed. Try again in a few minutes.",
          409,
        );
      }

      const [row] = await tx
        .update(products)
        .set({
          ...sent,
          billingInterval: next.billingInterval,
          // A trial is given once per email address, so it has to be asked for.
          checkoutFields: hasTrial(next)
            ? { ...next.checkoutFields, email: true }
            : next.checkoutFields,
        })
        .where(eq(products.id, id))
        .returning();

      if (prices) {
        await tx
          .update(productPrices)
          .set({ isActive: false })
          .where(eq(productPrices.productId, id));
      }
      if (prices && prices.length > 0) {
        await tx
          .insert(productPrices)
          .values(
            prices.map((price) => ({
              productId: id,
              livemode: existing.livemode,
              networkKey: price.networkKey,
              tokenSymbol: price.tokenSymbol,
              amount: BigInt(price.amount),
              isActive: true,
            })),
          )
          .onConflictDoUpdate({
            target: [
              productPrices.productId,
              productPrices.networkKey,
              productPrices.tokenSymbol,
            ],
            set: {
              amount: sql`excluded.amount`,
              isActive: sql`excluded.is_active`,
              updatedAt: new Date(),
            },
          });
      }
      return row;
    });

    if (result instanceof Response) return result;
    audit(request, caller, "product.updated", id, result.name);
    return NextResponse.json(result);
  },
);

export const DELETE = apiRoute<{ id: string }>({}, async (request, caller, { id }) => {
  const [archived] = isUuid(id)
    ? await db
        .update(products)
        .set({ isActive: false })
        .where(oneProduct(id, caller))
        .returning()
    : [];
  if (!archived) return notFound();
  audit(request, caller, "product.archived", id, archived.name);
  return NextResponse.json({ success: true });
});
