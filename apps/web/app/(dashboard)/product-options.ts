import { productPrices, products } from "@paylix/db/schema";
import { and, asc, eq, inArray } from "drizzle-orm";
import { tokenDecimalsFor } from "@/app/api/_shared/token-scale";
import { db } from "@/lib/db";
import { isServedNetwork } from "@/lib/deployment";
import { formatAmount } from "@/lib/format";
import { type Ctx, orgScope } from "@/lib/org-scope";
import type { ProductOption } from "./form-dialog";

/**
 * The products a link or a gift can be made for.
 * shortcut: the first 200 by name, give the field a search when a team has more.
 */
export async function productOptions(
  ctx: Ctx,
  type?: "one_time" | "subscription",
): Promise<ProductOption[]> {
  const found = await db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(
      and(
        orgScope(products, ctx),
        eq(products.isActive, true),
        eq(products.isInternal, false),
        type ? eq(products.type, type) : undefined,
      ),
    )
    .orderBy(asc(products.name))
    .limit(200);
  if (found.length === 0) return [];
  const prices = await db
    .select()
    .from(productPrices)
    .where(
      and(
        inArray(
          productPrices.productId,
          found.map((p) => p.id),
        ),
        eq(productPrices.isActive, true),
      ),
    );
  return found.flatMap((product) => {
    const payable = prices.filter(
      (p) => p.productId === product.id && isServedNetwork(p.networkKey, ctx.livemode),
    );
    if (payable.length === 0) return [];
    const [first] = payable;
    const decimals = tokenDecimalsFor(first.networkKey, first.tokenSymbol);
    return [
      {
        ...product,
        price:
          payable.length > 1
            ? "the buyer picks the currency"
            : decimals === null
              ? first.tokenSymbol
              : formatAmount(first.amount, { decimals, symbol: first.tokenSymbol }),
      },
    ];
  });
}
