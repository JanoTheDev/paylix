/**
 * A refund this browser started and the server has not recorded yet, so that a
 * closed tab does not lead to a second one.
 *
 * shortcut: only this browser knows, move it to the payment row when several
 * people of one team refund at the same time.
 */
export interface SentRefund {
  cents: number;
  reason: string;
  /** NULL while the wallet has not answered. */
  txHash: string | null;
  at: string;
  /** The customer's request it was sent for. NULL: started from the payment itself. */
  requestId: string | null;
}

export const keyOf = (paymentId: string) => `paylix:refund:${paymentId}`;

export function readSentRefund(paymentId: string): SentRefund | null {
  try {
    const value = JSON.parse(localStorage.getItem(keyOf(paymentId)) ?? "null");
    return value && Number.isInteger(value.cents) && typeof value.at === "string" ? value : null;
  } catch {
    return null;
  }
}

/** False when the browser keeps nothing: then do not open the wallet unwarned. */
export function saveSentRefund(paymentId: string, refund: SentRefund | null): boolean {
  try {
    if (refund) localStorage.setItem(keyOf(paymentId), JSON.stringify(refund));
    else localStorage.removeItem(keyOf(paymentId));
    return true;
  } catch {
    return false;
  }
}

/** Has another tab sent or started a refund since `shown` was put on this page? */
export function hasChanged(paymentId: string, shown: SentRefund | null): boolean {
  const now = readSentRefund(paymentId);
  return Boolean(now?.txHash) || now?.at !== shown?.at;
}

/**
 * Writes down a refund right before the wallet opens. `shown` is what the page
 * told the merchant about an earlier one: when another tab has changed that
 * since, nothing is written and nothing may be sent.
 */
export function startRefund(
  paymentId: string,
  shown: SentRefund | null,
  next: SentRefund,
): "started" | "changed" | "not_kept" {
  if (hasChanged(paymentId, shown)) return "changed";
  return saveSentRefund(paymentId, next) ? "started" : "not_kept";
}

/** Runs `work` unless another tab is sending a refund of this payment. False: it is. */
export async function whileAlone(paymentId: string, work: () => Promise<void>): Promise<boolean> {
  // Browsers have locks only on https and localhost. Without them startRefund() still looks.
  if (!globalThis.navigator?.locks) {
    await work();
    return true;
  }
  return navigator.locks.request(keyOf(paymentId), { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await work();
    return true;
  });
}

/** What an answer to "record this transfer" means. */
export function readAnswer(answer: {
  ok: boolean;
  code?: string;
  forRequest: boolean;
  /** Does this payment have a refund with that transaction? */
  recorded: boolean;
}): "recorded" | "already" | "other_job" | "wait" | "reverted" | "refused" {
  if (answer.ok) return "recorded";
  // The answer to an earlier try got lost. An approved request is no longer found.
  if (answer.recorded) {
    return !answer.forRequest || answer.code === "not_found" ? "already" : "other_job";
  }
  if (answer.code === "tx_not_found") return "wait";
  return answer.code === "tx_reverted" ? "reverted" : "refused";
}

/** "12.5" as 1250, or null when it is not an amount of at most `max` cents. */
export function readCents(input: string, max: number): number | null {
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 && cents <= max ? cents : null;
}
