import { generateHostedToken } from "./token";

const EU_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
  "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE",
]);

export interface ProfileInput {
  organizationId: string;
  legalName: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  postalCode: string;
  country: string;
  taxId: string | null;
  supportEmail: string;
  logoUrl: string | null;
  invoicePrefix: string;
  invoiceFooter: string | null;
}

export interface ProductInput {
  id: string;
  name: string;
  taxRateBps: number | null;
  reverseChargeEligible: boolean;
}

export interface CustomerInput {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  country: string | null;
  taxId: string | null;
}

export interface PaymentInput {
  id: string;
  /** Cents, all of them what was really paid. */
  amount: number;
  /** Tax contained in `amount`. */
  taxCents: number;
  taxRateBps: number | null;
  taxLabel: string | null;
  token: string;
  quantity: number;
}

export interface BuildInvoiceArgs {
  profile: ProfileInput;
  product: ProductInput;
  customer: CustomerInput;
  payment: PaymentInput;
  /** Coupon discount already taken off `payment.amount`. */
  discountCents: number;
  /** What a bill listed; without it the invoice has one line, the product. */
  lines?: { description: string; quantity: number; unitAmountCents: number }[];
  /** The number of this invoice, counted by the caller. */
  sequence: number;
}

export interface BuiltInvoice {
  invoice: {
    organizationId: string;
    paymentId: string;
    customerId: string;
    hostedToken: string;
    number: string;

    merchantLegalName: string;
    merchantAddressLine1: string;
    merchantAddressLine2: string | null;
    merchantCity: string;
    merchantPostalCode: string;
    merchantCountry: string;
    merchantTaxId: string | null;
    merchantSupportEmail: string;
    merchantLogoUrl: string | null;
    merchantFooter: string | null;

    customerName: string | null;
    customerEmail: string | null;
    customerCountry: string | null;
    customerTaxId: string | null;
    customerAddress: string | null;

    currency: string;
    subtotalCents: number;
    taxCents: number;
    totalCents: number;
    taxLabel: string | null;
    taxRateBps: number | null;
    reverseCharge: boolean;
  };
  lineItems: {
    description: string;
    quantity: number;
    unitAmountCents: number;
    amountCents: number;
  }[];
}

function formatNumber(prefix: string, sequence: number): string {
  const padded = String(sequence).padStart(6, "0");
  return `${prefix}${padded}`;
}

function computeCustomerName(c: CustomerInput): string | null {
  const parts = [c.firstName, c.lastName].filter((x): x is string => !!x);
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * Never computes a tax: the checkout did, the buyer signed the sum, and the
 * invoice repeats it. The total is always what was paid.
 */
export function buildInvoice(args: BuildInvoiceArgs): BuiltInvoice {
  const { profile, product, customer, payment, discountCents, sequence } = args;

  const { taxCents } = payment;
  const subtotalCents = payment.amount - taxCents;

  const reverseCharge =
    taxCents === 0 &&
    product.reverseChargeEligible &&
    !!customer.taxId &&
    !!customer.country &&
    EU_COUNTRIES.has(customer.country.toUpperCase());

  // Whole cents only: three for 10.00 has no unit price to show.
  const grossCents = subtotalCents + discountCents;
  const splits = grossCents % payment.quantity === 0;
  const listed = (args.lines ?? []).map((line) => ({
    ...line,
    amountCents: line.quantity * line.unitAmountCents,
  }));
  // An invoice whose lines do not add up to its total is worse than a short one.
  const addsUp = listed.length > 0 && listed.reduce((sum, l) => sum + l.amountCents, 0) === grossCents;
  const lineItems = addsUp
    ? listed
    : [
        {
          description: splits ? product.name : `${product.name} × ${payment.quantity}`,
          quantity: splits ? payment.quantity : 1,
          unitAmountCents: splits ? grossCents / payment.quantity : grossCents,
          amountCents: grossCents,
        },
      ];
  if (discountCents > 0) {
    lineItems.push({
      description: "Discount",
      quantity: 1,
      unitAmountCents: -discountCents,
      amountCents: -discountCents,
    });
  }

  return {
    invoice: {
      organizationId: profile.organizationId,
      paymentId: payment.id,
      customerId: customer.id,
      hostedToken: generateHostedToken(),
      number: formatNumber(profile.invoicePrefix, sequence),

      merchantLegalName: profile.legalName,
      merchantAddressLine1: profile.addressLine1,
      merchantAddressLine2: profile.addressLine2,
      merchantCity: profile.city,
      merchantPostalCode: profile.postalCode,
      merchantCountry: profile.country,
      merchantTaxId: profile.taxId,
      merchantSupportEmail: profile.supportEmail,
      merchantLogoUrl: profile.logoUrl,
      merchantFooter: profile.invoiceFooter,

      customerName: computeCustomerName(customer),
      customerEmail: customer.email,
      customerCountry: customer.country,
      customerTaxId: customer.taxId,
      customerAddress: null,

      currency: payment.token,
      subtotalCents,
      taxCents,
      totalCents: payment.amount,
      taxLabel: reverseCharge ? "Reverse charge — recipient liable" : payment.taxLabel,
      taxRateBps: reverseCharge ? product.taxRateBps : payment.taxRateBps,
      reverseCharge,
    },
    lineItems,
  };
}
