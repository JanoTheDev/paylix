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
}

const keyOf = (paymentId: string) => `paylix:refund:${paymentId}`;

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

/** "12.5" as 1250, or null when it is not an amount of at most `max` cents. */
export function readCents(input: string, max: number): number | null {
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 && cents <= max ? cents : null;
}
