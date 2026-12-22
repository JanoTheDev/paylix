import { revertOf } from "./subscription-abi";

/**
 * Whose fault is it that a charge did not go through?
 *
 * The keeper only sends a charge after it has seen that somebody can pay, so a
 * revert comes from the token: a blocked wallet, a frozen token. That counts
 * against the customer. Everything else is ours (RPC, gas, a wrong key, a
 * paused contract, the database) and never does.
 */
export type ChargeFailure = "token_blocked" | "ours";

const OUR_REVERTS = [
  "Not authorized to charge",
  "Not due yet",
  "Not active",
  "No such subscription",
  "Only relayer",
  "Gasless paused",
];

export function isOurRevert(revert: { name?: string; reason: string }): boolean {
  return (
    revert.name === "EnforcedPause" ||
    revert.name === "ReentrancyGuardReentrantCall" ||
    OUR_REVERTS.includes(revert.reason) ||
    // The node could not run the call because our wallet is empty.
    /gas required exceeds allowance/i.test(revert.reason)
  );
}

export function classifyChargeFailure(err: unknown): ChargeFailure {
  const revert = revertOf(err);
  return revert && !isOurRevert(revert) ? "token_blocked" : "ours";
}
