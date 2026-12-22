import { getToken, type NetworkKey } from "@paylix/config/networks";
import { productPrices, type products } from "@paylix/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import type { NextResponse } from "next/server";
import {
  isUnavailableNetwork,
  UNAVAILABLE_NETWORK_MESSAGE,
} from "@/app/_lib/utxo-payments";
import { apiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { isServedNetwork } from "@/lib/deployment";

type Product = typeof products.$inferSelect;

interface Shape {
  type: Product["type"];
  billingInterval?: Product["billingInterval"];
  trialDays?: number | null;
  trialMinutes?: number | null;
  minQuantity?: number;
  maxQuantity?: number | null;
}

const MAX_QUANTITY = 1_000_000;

export function hasTrial(product: Shape): boolean {
  return (
    product.type === "subscription" &&
    ((product.trialDays ?? 0) > 0 || (product.trialMinutes ?? 0) > 0)
  );
}

/** What must hold for the product as it will be stored, not only for the fields sent. */
export function checkProduct(product: Shape): NextResponse | null {
  if (product.type === "subscription" && !product.billingInterval) {
    return apiError(
      "validation_failed",
      "billingInterval is required for subscription products",
    );
  }
  if (Math.max(product.minQuantity ?? 1, product.maxQuantity ?? 1) > MAX_QUANTITY) {
    return apiError("validation_failed", `A quantity can be ${MAX_QUANTITY} at most`);
  }
  if (product.maxQuantity != null && product.maxQuantity < (product.minQuantity ?? 1)) {
    return apiError("validation_failed", "maxQuantity must not be below minQuantity");
  }
  return null;
}

/** The operator pays the gas of every renewal: one a minute is for tests only. */
export function checkInterval(
  interval: Product["billingInterval"] | undefined,
  livemode: boolean,
): NextResponse | null {
  return livemode && interval === "minutely"
    ? apiError("validation_failed", "The billing interval minutely only works in test mode")
    : null;
}

/** Every price must be one a buyer can pay on this server. */
export function checkPrices(
  prices: { networkKey: string; tokenSymbol: string }[],
  product: Shape,
  livemode: boolean,
): NextResponse | null {
  const seen = new Set<string>();
  for (const { networkKey, tokenSymbol } of prices) {
    const pair = `${networkKey}/${tokenSymbol}`;
    if (seen.has(pair)) {
      return apiError("invalid_price", `There is more than one price for ${pair}`);
    }
    seen.add(pair);

    if (isUnavailableNetwork(networkKey)) {
      return apiError("network_unavailable", UNAVAILABLE_NETWORK_MESSAGE, 409);
    }
    let signatureScheme: string;
    try {
      ({ signatureScheme } = getToken(networkKey as NetworkKey, tokenSymbol));
    } catch (err) {
      return apiError(
        "invalid_price",
        err instanceof Error ? err.message : "Invalid price entry",
      );
    }
    if (!isServedNetwork(networkKey, livemode)) {
      return apiError(
        "network_unavailable",
        `This server does not take ${livemode ? "live" : "test"} payments on ${networkKey}`,
        409,
      );
    }
    if (hasTrial(product) && signatureScheme !== "eip2612") {
      return apiError(
        "invalid_price",
        `${tokenSymbol} on ${networkKey} cannot be used for a product with a trial`,
      );
    }
  }
  return null;
}

/** Adds the active prices, amounts as strings because JSON has no bigint. */
export async function withPrices<T extends { id: string }>(rows: T[], livemode: boolean) {
  const prices =
    rows.length === 0
      ? []
      : await db
          .select()
          .from(productPrices)
          .where(
            and(
              inArray(
                productPrices.productId,
                rows.map((row) => row.id),
              ),
              eq(productPrices.livemode, livemode),
              eq(productPrices.isActive, true),
            ),
          )
          .orderBy(productPrices.createdAt, productPrices.id);
  const byProduct = new Map<string, unknown[]>();
  for (const price of prices) {
    const list = byProduct.get(price.productId) ?? [];
    list.push({ ...price, amount: price.amount.toString() });
    byProduct.set(price.productId, list);
  }
  return rows.map((row) => ({ ...row, prices: byProduct.get(row.id) ?? [] }));
}
