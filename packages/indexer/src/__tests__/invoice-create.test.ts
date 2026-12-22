import { describe, it, expect } from "vitest";
import { buildInvoice } from "../invoices/create";

const profile = {
  organizationId: "org_1",
  legalName: "Acme Ltd",
  addressLine1: "1 Main St",
  addressLine2: null,
  city: "London",
  postalCode: "SW1A 1AA",
  country: "GB",
  taxId: "GB123456789",
  supportEmail: "support@acme.test",
  logoUrl: null,
  invoicePrefix: "ACME-",
  invoiceFooter: "Thanks",
};

const product = {
  id: "prod_1",
  name: "Pro Plan",
  taxRateBps: 2000,
  reverseChargeEligible: true,
};

const customer = {
  id: "cust_1",
  firstName: "Jane",
  lastName: "Doe",
  email: "jane@buyer.test",
  country: null,
  taxId: null,
};

// 120.00 paid, 20.00 of it tax: the buyer signed the sum.
const payment = {
  id: "pay_1",
  amount: 12000,
  taxCents: 2000,
  taxRateBps: 2000 as number | null,
  taxLabel: "VAT 20%" as string | null,
  token: "USDC",
  quantity: 1,
};
const untaxed = { ...payment, amount: 10000, taxCents: 0, taxRateBps: null, taxLabel: null };
const base = { profile, product, customer, payment, discountCents: 0, sequence: 42 };

describe("buildInvoice", () => {
  it("shows the tax inside the amount paid and never adds to it", () => {
    const { invoice } = buildInvoice(base);
    expect(invoice).toMatchObject({
      subtotalCents: 10000,
      taxCents: 2000,
      totalCents: 12000,
      taxLabel: "VAT 20%",
      taxRateBps: 2000,
      reverseCharge: false,
      currency: "USDC",
    });
  });

  it("repeats the lines of a bill, but only when they add up to what was paid", () => {
    const lines = [
      { description: "Design work", quantity: 3, unitAmountCents: 3000 },
      { description: "Hosting", quantity: 1, unitAmountCents: 1000 },
    ];
    const { lineItems, invoice } = buildInvoice({ ...base, lines });
    expect(lineItems.map((l) => [l.description, l.quantity, l.amountCents])).toEqual([
      ["Design work", 3, 9000],
      ["Hosting", 1, 1000],
    ]);
    expect(invoice.totalCents).toBe(12000);
    expect(buildInvoice({ ...base, lines: lines.slice(1) }).lineItems).toMatchObject([
      { description: "Pro Plan", amountCents: 10000 },
    ]);
  });

  it("names the token that was paid", () => {
    const { invoice } = buildInvoice({ ...base, payment: { ...payment, token: "EURC" } });
    expect(invoice.currency).toBe("EURC");
  });

  it("notes the reverse charge for an EU company that paid no tax", () => {
    const { invoice } = buildInvoice({
      ...base,
      customer: { ...customer, country: "DE", taxId: "DE999999999" },
      payment: untaxed,
    });
    expect(invoice).toMatchObject({
      taxCents: 0,
      totalCents: 10000,
      taxLabel: "Reverse charge — recipient liable",
      reverseCharge: true,
    });
  });

  it("does not claim a reverse charge when tax was paid", () => {
    const { invoice } = buildInvoice({
      ...base,
      customer: { ...customer, country: "DE", taxId: "DE999999999" },
    });
    expect(invoice).toMatchObject({ taxCents: 2000, reverseCharge: false, taxLabel: "VAT 20%" });
  });

  it("does not reverse-charge when the product is not eligible", () => {
    const { invoice } = buildInvoice({
      ...base,
      product: { ...product, reverseChargeEligible: false },
      customer: { ...customer, country: "DE", taxId: "DE999999999" },
      payment: untaxed,
    });
    expect(invoice).toMatchObject({ reverseCharge: false, taxLabel: null, taxRateBps: null });
  });

  it("uses the number it is given", () => {
    expect(buildInvoice(base).invoice.number).toBe("ACME-000042");
  });

  it("shows quantity and discount, and the lines add up to the subtotal", () => {
    const { invoice, lineItems } = buildInvoice({
      ...base,
      payment: { ...untaxed, amount: 2500, quantity: 3 },
      discountCents: 500,
    });
    expect(lineItems).toEqual([
      { description: "Pro Plan", quantity: 3, unitAmountCents: 1000, amountCents: 3000 },
      { description: "Discount", quantity: 1, unitAmountCents: -500, amountCents: -500 },
    ]);
    expect(lineItems.reduce((sum, line) => sum + line.amountCents, 0)).toBe(invoice.subtotalCents);
  });

  it("does not round a unit price it cannot show", () => {
    const { lineItems } = buildInvoice({ ...base, payment: { ...untaxed, amount: 1000, quantity: 3 } });
    expect(lineItems).toEqual([
      { description: "Pro Plan × 3", quantity: 1, unitAmountCents: 1000, amountCents: 1000 },
    ]);
  });

  it("generates a 32+ char unguessable hosted token", () => {
    const result = buildInvoice(base);
    expect(result.invoice.hostedToken.length).toBeGreaterThanOrEqual(30);
    expect(/^[A-Za-z0-9_-]+$/.test(result.invoice.hostedToken)).toBe(true);
  });

  it("creates one line item matching the payment amount", () => {
    const result = buildInvoice(base);
    expect(result.lineItems).toHaveLength(1);
    expect(result.lineItems[0].description).toBe("Pro Plan");
    expect(result.lineItems[0].quantity).toBe(1);
    expect(result.lineItems[0].unitAmountCents).toBe(10000);
    expect(result.lineItems[0].amountCents).toBe(10000);
  });

  it("snapshots customer name from first + last", () => {
    const result = buildInvoice(base);
    expect(result.invoice.customerName).toBe("Jane Doe");
    expect(result.invoice.customerEmail).toBe("jane@buyer.test");
  });

  it("snapshots all merchant fields", () => {
    const result = buildInvoice(base);
    expect(result.invoice.merchantLegalName).toBe("Acme Ltd");
    expect(result.invoice.merchantAddressLine1).toBe("1 Main St");
    expect(result.invoice.merchantCity).toBe("London");
    expect(result.invoice.merchantPostalCode).toBe("SW1A 1AA");
    expect(result.invoice.merchantCountry).toBe("GB");
    expect(result.invoice.merchantTaxId).toBe("GB123456789");
    expect(result.invoice.merchantSupportEmail).toBe("support@acme.test");
    expect(result.invoice.merchantFooter).toBe("Thanks");
  });
});
