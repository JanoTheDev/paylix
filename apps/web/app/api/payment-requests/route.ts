import { customers, paymentRequests } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { createPaymentRequestSchema } from "@/lib/api-schemas/payment-requests";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import {
  createPaymentRequest,
  describeRequest,
  paymentRequestUrl,
} from "@/lib/payment-requests";
import { clientIp } from "../_shared/client-ip";
import { parseJsonBody, parseWith } from "../_shared/http";
import { listResponse, pageOf, readChoice, readPage } from "../_shared/pagination";

export const GET = apiRoute({ allowKey: true }, async (request, caller) => {
  const scope = orgScope(paymentRequests, caller);
  const status = readChoice(new URL(request.url).searchParams, "status", ["open", "paid", "void"]);
  if (!status.ok) return status.response;
  const page = await readPage(request, paymentRequests, scope);
  if (!page.ok) return page.response;
  const found = await db
    .select({ bill: paymentRequests, customerId: customers.customerId })
    .from(paymentRequests)
    .leftJoin(customers, eq(customers.id, paymentRequests.customerId))
    .where(
      and(
        scope,
        page.value.where,
        status.value ? eq(paymentRequests.status, status.value) : undefined,
      ),
    )
    .orderBy(...page.value.orderBy)
    .limit(page.value.limit + 1);
  const { rows, hasMore } = pageOf(found, page.value);
  return listResponse(
    rows.map(({ bill, customerId }) => describeRequest(bill, customerId)),
    hasMore,
    "paymentRequests",
  );
});

export const POST = apiRoute({ allowKey: true }, async (request, caller) =>
  withIdempotency(request, caller, async (rawBody) => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(createPaymentRequestSchema, body.data);
    if (!parsed.ok) return parsed.response;
    const made = await createPaymentRequest(caller, parsed.data);
    if (!made.ok) return apiError(made.code, made.message, made.status);

    const { bill, customerId } = made;
    void recordAudit({
      organizationId: caller.organizationId,
      livemode: caller.livemode,
      userId: caller.userId,
      apiKeyId: caller.apiKeyId,
      action: "payment_request.created",
      resourceType: "payment_request",
      resourceId: bill.id,
      details: { amount: bill.amount.toString(), tokenSymbol: bill.tokenSymbol },
      ipAddress: clientIp(request),
    });
    return NextResponse.json(
      { ...describeRequest(bill, customerId), url: paymentRequestUrl(bill) },
      { status: 201 },
    );
  }),
);
