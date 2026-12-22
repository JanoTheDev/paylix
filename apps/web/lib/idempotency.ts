import { createHash } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { idempotencyKeys } from "@paylix/db/schema";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { apiError } from "./api-error";
import { queryErrorText } from "./query-error";
import { readBodyText } from "./request-body";

const TTL_MS = 24 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 100;
const MAX_POLL_DURATION_MS = 10_000;
/**
 * After this an unfinished request counts as crashed and may run again. Must
 * stay above the longest handler: viem waits up to 3 minutes for a receipt.
 */
export const STALE_SENTINEL_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export function hashRequestBody(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

type SentinelRow = {
  requestHash: string;
  responseStatus: number | null;
  responseBody: unknown;
  completedAt: Date | null;
  createdAt: Date;
};

export type SentinelResult =
  | { kind: "miss" }
  | { kind: "hit"; responseStatus: number; responseBody: unknown }
  | { kind: "processing" }
  | { kind: "stale" }
  | { kind: "not_stored" }
  | { kind: "conflict" };

export function evaluateSentinel(input: {
  existing: SentinelRow | null;
  requestHash: string;
  now: Date;
}): SentinelResult {
  if (!input.existing) return { kind: "miss" };
  if (input.existing.requestHash !== input.requestHash) return { kind: "conflict" };

  if (input.existing.completedAt !== null && input.existing.responseStatus !== null) {
    if (input.existing.responseBody === null) return { kind: "not_stored" };
    return {
      kind: "hit",
      responseStatus: input.existing.responseStatus,
      responseBody: input.existing.responseBody,
    };
  }

  const age = input.now.getTime() - input.existing.createdAt.getTime();
  if (age > STALE_SENTINEL_MS) {
    return { kind: "stale" };
  }

  return { kind: "processing" };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

interface Reservation {
  organizationId: string;
  key: string;
  requestHash: string;
  livemode: boolean;
}

/** `createdAt` tells our reservation from that of a caller who took over. */
function ownRow(r: Reservation, createdAt: Date) {
  return and(
    eq(idempotencyKeys.organizationId, r.organizationId),
    eq(idempotencyKeys.key, r.key),
    eq(idempotencyKeys.createdAt, createdAt),
  );
}

/**
 * Claims the key in one statement, so of many simultaneous callers exactly one
 * wins. An expired row is replaced; an unfinished one only by the same request
 * and only once it counts as crashed.
 */
async function reserve(r: Reservation): Promise<Date | null> {
  const now = new Date();
  const fresh = {
    requestHash: r.requestHash,
    livemode: r.livemode,
    createdAt: now,
    expiresAt: new Date(now.getTime() + TTL_MS),
  };
  const [row] = await db
    .insert(idempotencyKeys)
    .values({ organizationId: r.organizationId, key: r.key, ...fresh })
    .onConflictDoUpdate({
      target: [idempotencyKeys.organizationId, idempotencyKeys.key],
      set: { ...fresh, responseStatus: null, responseBody: null, completedAt: null },
      setWhere: or(
        lt(idempotencyKeys.expiresAt, now),
        and(
          eq(idempotencyKeys.requestHash, r.requestHash),
          isNull(idempotencyKeys.completedAt),
          lt(idempotencyKeys.createdAt, new Date(now.getTime() - STALE_SENTINEL_MS)),
        ),
      ),
    })
    .returning({ createdAt: idempotencyKeys.createdAt });
  return row?.createdAt ?? null;
}

async function readSentinel(r: Reservation): Promise<SentinelRow | null> {
  const [row] = await db
    .select({
      requestHash: idempotencyKeys.requestHash,
      responseStatus: idempotencyKeys.responseStatus,
      responseBody: idempotencyKeys.responseBody,
      completedAt: idempotencyKeys.completedAt,
      createdAt: idempotencyKeys.createdAt,
    })
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.organizationId, r.organizationId),
        eq(idempotencyKeys.key, r.key),
      ),
    );
  return row ?? null;
}

async function release(r: Reservation, createdAt: Date): Promise<void> {
  await db
    .delete(idempotencyKeys)
    .where(ownRow(r, createdAt))
    .catch((err) => console.error("[idempotency] could not release a key:", queryErrorText(err)));
}

async function runAndStore(
  r: Reservation,
  createdAt: Date,
  run: () => Promise<Response>,
  secretResponse: boolean,
): Promise<Response> {
  let response: Response;
  try {
    response = await run();
  } catch (err) {
    await release(r, createdAt);
    throw err;
  }

  // Nothing was done, and the reason may be gone a minute later: a transaction
  // is mined, a subscription cancelled. Must not answer every retry for a day.
  if (!response.ok) {
    await release(r, createdAt);
    return response;
  }

  let responseBody: unknown = null;
  if (!secretResponse) {
    try {
      responseBody = await response.clone().json();
    } catch {
      await release(r, createdAt);
      return response;
    }
  }

  // The work is done. If this write fails the key stays reserved, because
  // freeing it would let a retry do the work a second time.
  await db
    .update(idempotencyKeys)
    .set({ responseStatus: response.status, responseBody, completedAt: new Date() })
    .where(ownRow(r, createdAt))
    .catch((err) => console.error("[idempotency] could not store a response:", queryErrorText(err)));
  return response;
}

let lastSweep = 0;
function sweepExpired(): void {
  if (Date.now() - lastSweep < SWEEP_INTERVAL_MS) return;
  lastSweep = Date.now();
  void db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.expiresAt, new Date()))
    .catch((err) => console.error("[idempotency] sweep failed:", queryErrorText(err)));
}

/**
 * Lets `handler` succeed once per Idempotency-Key and replays that answer. A
 * refusal or failure is not kept, so a handler must not refuse after it has
 * done its work.
 *
 * A key belongs to one team, one mode and one request: another method, path,
 * query or body with the same key is refused. Pass `secretResponse` when the
 * answer holds a secret; it is then never stored, and a repeat is refused.
 */
export async function withIdempotency(
  request: Request,
  // A bare id is for callers that do not pass their mode yet.
  scope: string | { organizationId: string; livemode: boolean },
  handler: (rawBody: string) => Promise<Response>,
  options: { secretResponse?: boolean } = {},
): Promise<Response> {
  const key = request.headers.get("idempotency-key");
  const body = await readBodyText(request);
  if (!body.ok) return body.response;
  const rawBody = body.text;

  if (!key) {
    return handler(rawBody);
  }

  if (key.length > 255) {
    return apiError(
      "invalid_idempotency_key",
      "Idempotency-Key must be 255 characters or fewer.",
      400,
    );
  }

  const { organizationId, livemode } =
    typeof scope === "string" ? { organizationId: scope, livemode: false } : scope;
  const mode = typeof scope === "string" ? "any" : livemode ? "live" : "test";
  const url = new URL(request.url);
  const reservation: Reservation = {
    organizationId,
    livemode,
    key: `${mode}:${key}`,
    requestHash: hashRequestBody(
      `${request.method} ${url.pathname}${url.search}\n${rawBody}`,
    ),
  };

  sweepExpired();
  const deadline = Date.now() + MAX_POLL_DURATION_MS;
  while (Date.now() < deadline) {
    const createdAt = await reserve(reservation);
    if (createdAt) {
      return runAndStore(
        reservation,
        createdAt,
        () => handler(rawBody),
        options.secretResponse ?? false,
      );
    }

    const decision = evaluateSentinel({
      existing: await readSentinel(reservation),
      requestHash: reservation.requestHash,
      now: new Date(),
    });
    if (decision.kind === "hit") {
      return NextResponse.json(decision.responseBody, { status: decision.responseStatus });
    }
    if (decision.kind === "conflict") {
      return apiError(
        "idempotency_key_reused",
        "Idempotency-Key was already used for a different request.",
        409,
      );
    }
    if (decision.kind === "not_stored") {
      return apiError(
        "idempotency_response_not_stored",
        "This request already succeeded. Its response was not kept, so it cannot be repeated.",
        409,
      );
    }
    // Still running, or just freed: try again shortly.
    await sleep(POLL_INTERVAL_MS);
  }

  return apiError(
    "idempotency_processing_timeout",
    "Another request with the same Idempotency-Key is still processing. Retry after a short delay.",
    503,
  );
}
