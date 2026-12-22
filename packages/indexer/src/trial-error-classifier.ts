import { isOurRevert } from "./charge-error";
import { revertOf } from "./subscription-abi";

export type TrialConversionError =
  | "insufficient_balance"
  | "allowance_revoked"
  | "permit_expired"
  | "nonce_drift"
  /**
   * The stored signature was made for another contract or an older message
   * format. It can never verify and the buyer has to sign again. Read from the
   * stored row, never from a revert: see checkIntentCompatibility.
   */
  | "intent_schema_outdated"
  | "unknown";

/**
 * Reads only what the contract or the token answered. "ours" is everything
 * else, and settings of the operator that stop every trial alike: the trial
 * waits and nothing counts against the buyer.
 */
export function classifyTrialConversionError(err: unknown): TrialConversionError | "ours" {
  const revert = revertOf(err);
  if (!revert || isOurRevert(revert)) return "ours";
  const { name, reason } = revert;

  if (/^(Token not accepted|Fee above signed max)$/.test(reason)) return "ours";
  if (name === "ERC20InsufficientBalance" || /exceeds balance/i.test(reason)) {
    return "insufficient_balance";
  }
  if (name === "ERC20InsufficientAllowance" || /(insufficient|exceeds) allowance/i.test(reason)) {
    return "allowance_revoked";
  }
  if (/expired/i.test(reason)) return "permit_expired";
  if (/^Invalid (intent signature|signer)$|nonce used/i.test(reason)) return "nonce_drift";
  if (reason === "Bad intent signature length") return "intent_schema_outdated";
  return "unknown";
}
