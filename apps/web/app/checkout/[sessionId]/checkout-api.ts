import type { CheckoutState } from "./types";

export interface Answer {
  ok: boolean;
  status: number;
  /** `error.code` of a refusal. */
  code: string | null;
  /** The parsed body; an empty object when there was none. */
  body: Record<string, unknown>;
}

export type CheckoutApi = ReturnType<typeof createCheckoutApi>;

/** Calls the routes of one checkout. Throws only when no answer came at all. */
export function createCheckoutApi(id: string, key: string | null) {
  let clockOffset = 0;

  async function request(path: string, method: string, body?: unknown): Promise<Answer> {
    const res = await fetch(`/api/checkout/${id}${path}`, {
      method,
      cache: "no-store",
      headers: {
        ...(key ? { "x-checkout-key": key } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sentAt = Date.parse(res.headers.get("date") ?? "");
    if (sentAt) clockOffset = sentAt - Date.now();
    const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const error = parsed?.error as { code?: string } | undefined;
    return { ok: res.ok, status: res.status, code: error?.code ?? null, body: parsed ?? {} };
  }

  return {
    request,
    /** The server's time: a signature must not expire because this clock is wrong. */
    now: () => new Date(Date.now() + clockOffset),
  };
}

const STATE_KEYS = [
  "status",
  "amount",
  "subtotalAmount",
  "discountAmount",
  "taxAmount",
  "taxRateBps",
  "taxLabel",
  "tokenSymbol",
  "merchantWallet",
  "maxFeeBps",
  "expiresAt",
] as const satisfies readonly (keyof CheckoutState)[];

/** The parts of an answer that change what the page shows. */
export function stateIn(body: Record<string, unknown>): Partial<CheckoutState> {
  return Object.fromEntries(STATE_KEYS.filter((k) => k in body).map((k) => [k, body[k]]));
}
