import {
  hmacSha256Hex,
  hmacSha256HexAsync,
  timingSafeEqualHex,
  toBytes,
} from "./hmac";
import type { PaylixEvent } from "./events";
import type { WebhookSignParams, WebhookVerifyParams } from "./types";

const DEFAULT_MAX_AGE = 300; // 5 minutes

const decoder = new TextDecoder("utf-8");

function payloadString(payload: string | Uint8Array): string {
  return typeof payload === "string" ? payload : decoder.decode(toBytes(payload));
}

/**
 * What to HMAC and what to compare it against.
 *
 * Everything except the digest itself — header parsing, format detection,
 * and the freshness window — is decided here, so `verify` and `verifyAsync`
 * cannot drift apart on anything but which HMAC they call. `null` means
 * "reject without hashing".
 */
interface Challenge {
  input: string;
  provided: string[];
}

function buildChallenge(params: WebhookVerifyParams): Challenge | null {
  const {
    payload,
    signature,
    secret,
    maxAgeSeconds = DEFAULT_MAX_AGE,
    nowSeconds,
  } = params;

  // Callers read these from headers and the environment, so the types are a
  // hope. Above all an empty secret: anybody can compute that signature.
  if (typeof secret !== "string" || secret === "") return null;
  if (typeof signature !== "string") return null;
  if (typeof payload !== "string" && !ArrayBuffer.isView(payload)) return null;

  let ts: string | null = null;
  // One per secret: while a secret is being rotated there are two.
  const provided: string[] = [];
  for (const part of signature.split(",").map((s) => s.trim())) {
    if (part.startsWith("t=")) ts = part.slice(2);
    else if (part.startsWith("v1=")) provided.push(part.slice(3));
  }
  if (!ts || !/^\d+$/.test(ts) || provided.length === 0) return null;

  const now = nowSeconds ?? Math.floor(Date.now() / 1000);
  // Written this way round so that NaN rejects.
  if (!(Math.abs(now - Number(ts)) <= maxAgeSeconds)) return null;

  return { input: `${ts}.${payloadString(payload)}`, provided };
}

function matches(digest: string, provided: string[]): boolean {
  return provided.some((p) => timingSafeEqualHex(digest, p));
}

/**
 * Like {@link WebhookVerifyParams}, but takes a header or variable that may be
 * missing as it is; `parse` then throws.
 */
export type WebhookParseParams = Omit<WebhookVerifyParams, "signature" | "secret"> & {
  signature: string | string[] | null | undefined;
  secret: string | undefined;
};

/** Thrown by {@link webhooks.parse} for a delivery that must not be trusted. */
export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookVerificationError";
    Object.setPrototypeOf(this, WebhookVerificationError.prototype);
  }
}

/**
 * Webhook signature verification.
 *
 * {@link webhooks.parse} checks the signature and returns the typed event;
 * most handlers need nothing else. {@link webhooks.sign} makes a signature for
 * your own tests.
 *
 * Two entry points with identical arguments and results:
 * {@link webhooks.verifyAsync} (preferred — defers the HMAC to the
 * platform's `crypto.subtle`) and {@link webhooks.verify} (synchronous,
 * uses the bundled HMAC).
 *
 * Neither reaches for `node:crypto`, so this module is safe to import from
 * Next.js edge routes, Cloudflare Workers, Deno, Bun, and browser bundles
 * as well as Node.
 *
 * Also available on its own entry point — `import { webhooks } from
 * '@paylix/sdk/webhooks'` — when you want signature checking without
 * pulling in the HTTP client.
 */
export const webhooks = {
  /**
   * Verifies the `x-paylix-signature` header of a webhook:
   *
   *   t=<unix_seconds>,v1=<hmac of "t.body">
   *
   * A signature older than `maxAgeSeconds` (default 300) is refused, so a
   * recorded delivery cannot be sent again later. While you rotate a secret
   * the header holds two `v1` values and either one is enough.
   *
   * Pass the **raw** body. Re-serializing a parsed object changes key
   * order and produces a different digest.
   *
   * @returns `true` only when the signature is valid and fresh. Never throws:
   * a missing secret, header or body gives `false`.
   *
   * @example
   * ```ts
   * const ok = webhooks.verify({
   *   payload: rawBody,
   *   signature: req.headers['x-paylix-signature'],
   *   secret: process.env.PAYLIX_WEBHOOK_SECRET!,
   * })
   * if (!ok) return res.status(400).end()
   * ```
   */
  verify(params: WebhookVerifyParams): boolean {
    const challenge = buildChallenge(params);
    if (!challenge) return false;
    return matches(
      hmacSha256Hex(params.secret, challenge.input),
      challenge.provided,
    );
  },

  /**
   * Identical to {@link webhooks.verify}, but computes the HMAC with the
   * platform's `crypto.subtle` instead of the bundled implementation.
   *
   * **Prefer this when you can `await`.** It defers the primitive to an
   * audited, usually native implementation; `verify` exists because
   * `crypto.subtle` is async-only and the synchronous signature is part of
   * the published contract.
   *
   * Same inputs, same result, same never-throws-on-bad-input behaviour —
   * except that it rejects if the runtime has no `crypto.subtle` at all
   * (pre-18 Node, or a browser on an insecure origin), in which case fall
   * back to `verify`.
   *
   * @example
   * ```ts
   * if (!(await webhooks.verifyAsync({ payload: rawBody, signature, secret }))) {
   *   return new Response('bad signature', { status: 400 })
   * }
   * ```
   */
  async verifyAsync(params: WebhookVerifyParams): Promise<boolean> {
    const challenge = buildChallenge(params);
    if (!challenge) return false;
    return matches(
      await hmacSha256HexAsync(params.secret, challenge.input),
      challenge.provided,
    );
  },

  /**
   * Verifies a webhook and returns the event, typed by its name.
   *
   * @throws {WebhookVerificationError} when the signature is wrong or too old,
   * or the body is not a Paylix event. Answer 400 and do nothing else.
   *
   * @example
   * ```ts
   * const event = webhooks.parse({
   *   payload: await request.text(),
   *   signature: request.headers.get('x-paylix-signature'),
   *   secret: process.env.PAYLIX_WEBHOOK_SECRET,
   * })
   * // A test event is signed like a real one: do not deliver goods for it.
   * if (!event.livemode && process.env.ACCEPT_TEST_EVENTS !== 'true') return
   * if (event.event === 'payment.confirmed') {
   *   await fulfil(event.data.checkoutId, event.data.metadata)
   * }
   * ```
   */
  parse(params: WebhookParseParams): PaylixEvent {
    if (!params.secret) {
      throw new WebhookVerificationError("Paylix: the webhook secret is not set");
    }
    if (!webhooks.verify(params as WebhookVerifyParams)) {
      throw new WebhookVerificationError(
        "Paylix: the webhook signature is missing, wrong or too old",
      );
    }
    let body: unknown;
    try {
      body = JSON.parse(payloadString(params.payload));
    } catch {
      body = null;
    }
    const event = body as Partial<PaylixEvent> | null;
    if (typeof event?.event !== "string" || typeof event.data !== "object" || !event.data) {
      throw new WebhookVerificationError("Paylix: the webhook body is not a Paylix event");
    }
    // Without an id a handler that skips repeats would skip every event but
    // the first, so say it instead of returning `undefined`.
    if (typeof event.id !== "string") {
      throw new WebhookVerificationError(
        "Paylix: the webhook has no event id; update your Paylix server",
      );
    }
    return event as PaylixEvent;
  },

  /**
   * Makes the `x-paylix-signature` header for a body, so your tests can send
   * your own handler a webhook that verifies.
   */
  sign({ payload, secret, timestampSeconds }: WebhookSignParams): string {
    if (!secret) throw new Error("Paylix: secret is required");
    const ts = timestampSeconds ?? Math.floor(Date.now() / 1000);
    return `t=${ts},v1=${hmacSha256Hex(secret, `${ts}.${payloadString(payload)}`)}`;
  },
};

export type { WebhookSignParams, WebhookVerifyParams, WebhookEvent } from "./types";
export type { PaylixEvent, WebhookEventMap, WebhookEventName } from "./events";
