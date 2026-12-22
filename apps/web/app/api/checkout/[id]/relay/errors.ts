import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
} from "viem";

/** A refusal the buyer may read. Anything else that is thrown stays in the log. */
export class RelayError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const unreachable = () =>
  new RelayError(
    "network_unreachable",
    "The network does not answer right now. Nothing was charged. Please try again.",
    503,
  );

export const unavailable = () =>
  new RelayError(
    "gasless_unavailable",
    "Payments are not possible right now. Nothing was charged.",
    503,
  );

export const chargeRunning = () =>
  new RelayError(
    "invalid_state",
    "The overdue payment is being taken right now. Try again in a few minutes.",
    409,
  );

export const badSignature = () =>
  new RelayError(
    "invalid_signature",
    "The signature does not match this payment. Nothing was charged. Please sign again.",
    400,
  );

/** The contract's own reason, or null when the call never got an answer. */
export function revertReason(err: unknown): string | null {
  if (!(err instanceof BaseError)) return null;
  const revert = err.walk(
    (e) =>
      e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError,
  );
  if (!revert) return null;
  return revert instanceof ContractFunctionRevertedError
    ? (revert.reason ?? revert.signature ?? "")
    : "";
}

/** OpenZeppelin's `EnforcedPause()`. */
const PAUSED_SELECTOR = "0xd93c0665";

/** What a refused trial run of the transaction means for the buyer. */
export function explainRevert(reason: string): RelayError {
  if (/intent signature|invalid signer|0xf645eedf|0xfce698f7|0xd78bce0c/i.test(reason)) {
    return badSignature();
  }
  if (/nonce used/i.test(reason)) {
    return new RelayError("session_already_relayed", "This checkout was already paid.", 409);
  }
  if (/expired/i.test(reason)) {
    return new RelayError("deadline_passed", "The signature has expired. Please sign again.", 400);
  }
  if (/fee above signed max/i.test(reason)) return feeChanged();
  if (/gasless paused|only relayer/i.test(reason) || reason.includes(PAUSED_SELECTOR)) {
    return unavailable();
  }
  return new RelayError(
    "relay_failed",
    "The network refused this payment. Nothing was charged.",
    502,
  );
}

export const feeChanged = () =>
  new RelayError(
    "fee_above_signed_max",
    "The platform fee changed after this checkout was quoted. Start a new checkout to continue.",
    409,
  );
