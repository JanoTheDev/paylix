import { describe, it, expect } from "vitest";
import { createProductSchema } from "@/lib/api-schemas/products";

const price = (amount: string) => [
  { networkKey: "base-sepolia", tokenSymbol: "USDC", amount },
];

describe("Product API validation", () => {
  it("accepts valid one-time product", () => {
    const result = createProductSchema.safeParse({
      name: "Pro License",
      type: "one_time",
      prices: price("2999"),
    });
    expect(result.success).toBe(true);
  });

  it("accepts valid subscription product", () => {
    const result = createProductSchema.safeParse({
      name: "Pro Plan",
      type: "subscription",
      prices: price("1000"),
      billingInterval: "monthly",
      checkoutFields: { email: true, firstName: true },
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty name", () => {
    const result = createProductSchema.safeParse({
      name: "",
      type: "one_time",
      prices: price("100"),
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative price", () => {
    const result = createProductSchema.safeParse({
      name: "Test",
      type: "one_time",
      prices: price("-100"),
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid type", () => {
    const result = createProductSchema.safeParse({
      name: "Test",
      type: "recurring",
      prices: price("100"),
    });
    expect(result.success).toBe(false);
  });

  it("accepts metadata", () => {
    const result = createProductSchema.safeParse({
      name: "Test",
      type: "one_time",
      prices: price("100"),
      metadata: { tier: "premium", features: "api,webhooks" },
    });
    expect(result.success).toBe(true);
  });
});
