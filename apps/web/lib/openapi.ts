import {
  API_ERROR_CODES,
  SDK_METHODS,
  WEBHOOK_EVENTS,
  WEBHOOK_SIGNATURE_HEADER,
  type ApiOperation,
  type SdkMethod,
} from "@paylix/config/api-contract";
import { z } from "zod/v4";
import * as blocklist from "./api-schemas/blocklist";
import * as checkout from "./api-schemas/checkout";
import * as coupons from "./api-schemas/coupons";
import * as customers from "./api-schemas/customers";
import * as faucet from "./api-schemas/faucet";
import * as links from "./api-schemas/payment-links";
import * as requests from "./api-schemas/payment-requests";
import * as payments from "./api-schemas/payments";
import * as products from "./api-schemas/products";
import { okSchema, successSchema } from "./api-schemas/shared";
import * as subscriptions from "./api-schemas/subscriptions";
import * as webhooks from "./api-schemas/webhooks";

interface Shapes {
  body?: z.ZodType;
  /** The body may be left out altogether. */
  bodyOptional?: true;
  /** The answer; for a list, one row of it. */
  result: z.ZodType;
  /** Success status, 200 unless given. */
  status?: number;
  /** Filters besides the ones every list takes. */
  filters?: Record<string, z.ZodType>;
}

const customerFilter = z.string().describe("Your own id for the customer.");
const metadataFilter = z
  .record(z.string(), z.string())
  .describe("metadata[key]=value; every pair has to match. At most 10, each key once.");
const wrap = <T extends z.ZodType>(key: string, schema: T) =>
  z.object({ [key]: schema });

/** A method missing here does not compile. */
const SHAPES: Record<SdkMethod, Shapes> = {
  createCheckout: { body: checkout.createCheckoutSchema, result: checkout.createCheckoutResultSchema, status: 201 },
  getCheckout: { result: checkout.checkoutSchema },
  applyCouponToCheckout: { body: checkout.applyCouponSchema, result: checkout.applyCouponResultSchema },
  removeCouponFromCheckout: { result: okSchema },

  createSubscription: { body: checkout.createCheckoutSchema, result: checkout.createCheckoutResultSchema, status: 201 },
  getSubscription: { result: subscriptions.subscriptionSchema },
  listSubscriptions: {
    result: subscriptions.subscriptionSchema,
    filters: { customerId: customerFilter, status: subscriptions.subscriptionStatusSchema, metadata: metadataFilter },
  },
  giftSubscription: { body: subscriptions.giftSubscriptionSchema, result: subscriptions.giftedSubscriptionSchema, status: 201 },
  cancelSubscription: { result: subscriptions.cancelResultSchema },
  scheduleSubscriptionCancellation: {
    // The route also takes "immediate", also when `when` is left out: too easy to
    // hit by accident under this name.
    body: z.object({ when: z.literal("period_end") }),
    result: subscriptions.cancelScheduledResultSchema,
  },
  resumeSubscriptionSchedule: { result: successSchema },
  pauseSubscription: { result: successSchema },
  resumeSubscription: { result: successSchema },
  changeSubscriptionPlan: { body: subscriptions.changePlanSchema, result: checkout.createCheckoutResultSchema, status: 201 },
  updateSubscriptionWallet: { body: subscriptions.updateWalletSchema, result: checkout.createCheckoutResultSchema, status: 201 },
  extendTrial: { body: subscriptions.extendTrialSchema, result: subscriptions.extendTrialResultSchema },
  cancelTrial: { result: okSchema },
  retryTrial: { result: okSchema },
  compCharge: { result: subscriptions.compChargeResultSchema },
  rescheduleSubscription: { body: subscriptions.rescheduleSchema, result: subscriptions.rescheduleResultSchema },

  verifyPayment: { result: payments.paymentVerificationSchema },
  getPayment: { result: payments.paymentVerificationSchema },
  listPayments: {
    result: payments.paymentSchema,
    filters: { customerId: customerFilter, status: payments.paymentStatusSchema, metadata: metadataFilter },
  },
  refundPayment: { body: payments.refundPaymentSchema, result: payments.refundSchema, status: 201 },
  listRefunds: { result: payments.refundSchema },
  listRefundRequests: { result: payments.refundRequestSchema, filters: { status: payments.refundRequestStatusSchema } },
  listInvoices: { result: payments.invoiceSummarySchema },

  createCustomer: { body: customers.createCustomerSchema, result: wrap("customer", customers.customerSchema) },
  getCustomer: { result: customers.customerDetailSchema },
  listCustomers: { result: customers.customerSchema },
  updateCustomer: { body: customers.updateCustomerSchema, result: wrap("customer", customers.customerSchema) },
  deleteCustomer: { body: customers.deleteCustomerSchema, bodyOptional: true, result: customers.deletedCustomerSchema },
  getCustomerPortal: { result: customers.customerDetailSchema },
  createPortalSession: { result: customers.portalSessionSchema },
  listCustomerInvoices: { result: customers.customerInvoiceSchema },

  createProduct: { body: products.createProductSchema, result: products.productSchema, status: 201 },
  getProduct: { result: products.productSchema },
  listProducts: { result: products.productSchema },
  updateProduct: { body: products.updateProductSchema, result: products.productSchema },

  createPaymentLink: { body: links.createPaymentLinkSchema, result: links.paymentLinkSchema, status: 201 },
  getPaymentLink: { result: links.paymentLinkSchema },
  listPaymentLinks: { result: links.paymentLinkSchema },
  updatePaymentLink: { body: links.updatePaymentLinkSchema, result: links.paymentLinkSchema },
  archivePaymentLink: { result: successSchema },

  createPaymentRequest: { body: requests.createPaymentRequestSchema, result: requests.paymentRequestSchema, status: 201 },
  getPaymentRequest: { result: requests.paymentRequestSchema },
  listPaymentRequests: { result: requests.paymentRequestSchema, filters: { status: requests.paymentRequestSchema.shape.status } },
  voidPaymentRequest: { result: requests.paymentRequestSchema },

  createCoupon: { body: coupons.createCouponSchema, result: coupons.couponSchema, status: 201 },
  listCoupons: { result: coupons.couponSchema },
  archiveCoupon: { result: successSchema },
  listBlocklist: { result: blocklist.blocklistEntrySchema },
  addBlocklistEntry: { body: blocklist.addBlocklistEntrySchema, result: blocklist.blocklistEntrySchema, status: 201 },
  removeBlocklistEntry: { result: successSchema },

  createWebhook: { body: webhooks.createWebhookSchema, result: webhooks.createdWebhookSchema, status: 201 },
  getWebhook: { result: webhooks.webhookSchema },
  listWebhooks: { result: webhooks.webhookSchema },
  updateWebhook: { body: webhooks.updateWebhookSchema, result: webhooks.webhookSchema },
  rotateWebhookSecret: { result: webhooks.rotatedSecretSchema },
  deleteWebhook: { result: successSchema },
  listWebhookDeliveries: {
    result: webhooks.webhookDeliverySchema,
    filters: { status: webhooks.webhookDeliverySchema.shape.status, event: z.string() },
  },
  sendTestWebhook: { body: webhooks.sendTestWebhookSchema, result: webhooks.sendTestResultSchema },
  replayWebhookDelivery: { result: webhooks.replayResultSchema },

  testFaucet: { body: faucet.faucetSchema, result: faucet.faucetResultSchema },
};

/** The whole answer of a method, list wrapping included. */
export function responseSchema(method: SdkMethod): z.ZodType {
  const { result } = SHAPES[method];
  const { list } = SDK_METHODS[method] as ApiOperation;
  if (!list) return result;
  if (list === "array") return z.array(result);
  return z.object({ [list]: z.array(result), has_more: z.boolean() });
}

/** What a method accepts as body, if anything. */
export function bodySchema(method: SdkMethod): z.ZodType | undefined {
  return SHAPES[method].body;
}

function jsonSchema(schema: z.ZodType, io: "input" | "output") {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    io,
    // Answers can hold more fields than documented, now and later.
    override: ({ jsonSchema: node }) => {
      if (node.additionalProperties === false) delete node.additionalProperties;
    },
  });
  return rest;
}

const json = (schema: unknown) => ({ "application/json": { schema } });

const errorResponse = (description: string, headers?: Record<string, unknown>) => ({
  description,
  ...(headers ? { headers } : {}),
  content: json({ $ref: "#/components/schemas/Error" }),
});

const PAGE_PARAMETERS: Record<string, z.ZodType> = {
  limit: z.number().int().min(1).max(100),
  starting_after: z.string().uuid().describe("The id of the last row you have."),
  created_after: z.string().datetime(),
  created_before: z.string().datetime(),
};

function parameters(op: ApiOperation, filters: Record<string, z.ZodType> = {}) {
  const query = { ...(op.list ? PAGE_PARAMETERS : {}), ...filters };
  return [
    ...(op.path.includes("{id}")
      ? [{ name: "id", in: "path", required: true, schema: { type: "string" } }]
      : []),
    ...Object.entries(query).map(([name, schema]) => ({
      name,
      in: "query",
      schema: jsonSchema(schema, "input"),
      ...(name === "metadata" ? { style: "deepObject", explode: true } : {}),
    })),
    ...(op.idempotent ? [{ $ref: "#/components/parameters/IdempotencyKey" }] : []),
  ];
}

export function buildOpenApi() {
  const paths: Record<string, Record<string, Record<string, unknown>>> = {};

  for (const [name, operation] of Object.entries(SDK_METHODS)) {
    const method = name as SdkMethod;
    const op: ApiOperation = operation;
    const verb = op.verb.toLowerCase();
    paths[op.path] ??= {};
    const existing = paths[op.path][verb];
    if (existing) {
      // Two SDK methods over one route.
      (existing["x-sdk-methods"] as string[]).push(name);
      continue;
    }

    const { body, bodyOptional, status = 200, filters } = SHAPES[method];
    paths[op.path][verb] = {
      operationId: name,
      tags: [op.group],
      summary: op.summary,
      "x-sdk-methods": [name],
      parameters: parameters(op, filters),
      ...(body
        ? { requestBody: { required: !bodyOptional, content: json(jsonSchema(body, "input")) } }
        : {}),
      responses: {
        [status]: {
          description: "Success",
          content: json(jsonSchema(responseSchema(method), "output")),
        },
        400: errorResponse("A field or filter has a wrong value."),
        401: errorResponse("The API key is missing, wrong or revoked."),
        ...(op.path.includes("{id}")
          ? { 404: errorResponse("Nothing with this id in this team and mode.") }
          : {}),
        429: errorResponse("Too many requests.", {
          "Retry-After": { description: "Seconds to wait.", schema: { type: "integer" } },
        }),
        default: errorResponse("Any other failure; see `error.code`."),
      },
    };
  }

  const apiCodes = Object.entries(API_ERROR_CODES)
    .filter(([, spec]) => spec.audience === "api")
    .map(([code]) => code);

  return {
    openapi: "3.1.0",
    info: {
      title: "Paylix API",
      version: "0.2.0",
      description:
        "Amounts are integer cents unless a field says otherwise. New fields, events and error codes can appear at any time; ignore the ones you do not know.",
    },
    servers: [{ url: "/" }],
    security: [{ secretKey: [] }],
    paths,
    webhooks: Object.fromEntries(
      Object.entries(WEBHOOK_EVENTS).map(([event, spec]) => [
        event,
        {
          post: {
            summary: spec.summary,
            // Signed with the endpoint's secret instead of an API key.
            security: [],
            parameters: [
              {
                name: WEBHOOK_SIGNATURE_HEADER,
                in: "header",
                required: true,
                schema: { type: "string" },
              },
            ],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/WebhookEnvelope" },
                  example: {
                    id: "0b8f7f0e-3c0f-4a52-8a53-5f0f3f8e2b11",
                    event,
                    livemode: true,
                    timestamp: "2026-01-15T12:00:00.000Z",
                    data: spec.data,
                  },
                },
              },
            },
            responses: { "2XX": { description: "Received" } },
          },
        },
      ]),
    ),
    components: {
      securitySchemes: {
        secretKey: {
          type: "http",
          scheme: "bearer",
          description: "A secret key, `sk_test_` or `sk_live_`. Server side only.",
        },
      },
      parameters: {
        IdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          description: "The same key and request give the first successful answer again. Errors are not kept.",
          schema: { type: "string", maxLength: 255 },
        },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string", examples: apiCodes },
                message: { type: "string" },
              },
            },
          },
        },
        WebhookEnvelope: {
          type: "object",
          required: ["id", "event", "livemode", "timestamp", "data"],
          properties: {
            id: { type: "string", description: "The same on every retry and replay." },
            event: { type: "string", enum: Object.keys(WEBHOOK_EVENTS) },
            livemode: { type: "boolean" },
            timestamp: { type: "string", format: "date-time" },
            data: { type: "object" },
          },
        },
      },
    },
  };
}
