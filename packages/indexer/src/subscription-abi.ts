import {
  BaseError,
  ContractFunctionRevertedError,
  parseAbi,
  parseEventLogs,
  RpcRequestError,
  type Log,
} from "viem";

/** Everything the billing side calls. A test compares it with the exported ABI. */
export const SUBSCRIPTION_MANAGER_ABI = parseAbi([
  "function FLOW_EIP2612() view returns (uint8)",
  "struct PermitParams { address token; address buyer; address merchant; uint256 amount; uint256 interval; bytes32 productId; bytes32 customerId; uint256 permitValue; uint256 maxFeeBps; uint256 deadline; uint8 v; bytes32 r; bytes32 s; }",
  "struct DiscountParams { address token; address buyer; address merchant; uint256 amount; uint256 interval; bytes32 productId; bytes32 customerId; uint256 permitValue; uint256 discountAmount; uint256 discountCycles; uint256 maxFeeBps; uint256 deadline; uint8 v; bytes32 r; bytes32 s; }",
  "function createSubscriptionWithPermit(PermitParams p, bytes intentSignature) returns (uint256)",
  "function createSubscriptionWithPermitDiscount(DiscountParams p, bytes intentSignature) returns (uint256)",
  "function chargeSubscription(uint256 subscriptionId)",
  "function cancelSubscriptionByRelayerForSubscriber(uint256 subscriptionId, address subscriber)",
  "function subscriptions(uint256 id) view returns (address subscriber, address merchant, address token, uint256 amount, uint256 interval, uint256 nextChargeDate, bytes32 productId, bytes32 customerId, uint256 createdAt, uint8 status, uint256 totalCharged)",
  "function subscriptionDiscounts(uint256 id) view returns (uint256 discountAmount, uint256 discountCyclesRemaining)",
  "function isPermit2Subscription(uint256 id) view returns (bool)",
  "function getSubscriptionBackups(uint256 subscriptionId) view returns (address[])",
  "function backupPayerMaxAmount(uint256 id, address backup) view returns (uint256)",
  "function relayer() view returns (address)",
  "event SubscriptionCreated(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant, address token, uint256 amount, uint256 interval, bytes32 productId, bytes32 customerId)",
  "event PaymentReceived(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant, address token, uint256 amount, uint256 fee, uint256 timestamp)",
  "event SubscriptionPastDue(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant)",
  "event SubscriptionCancelled(uint256 indexed subscriptionId)",
  "error EnforcedPause()",
  "error ReentrancyGuardReentrantCall()",
]);

/** Only on contracts from version 2 on. */
export const VERSION_2_ABI = parseAbi([
  "function version() view returns (string)",
  "function keeper() view returns (address)",
  "function holdSubscription(uint256 subscriptionId)",
]);

/** Errors of the token itself reach us through the manager. */
export const TOKEN_ERRORS_ABI = parseAbi([
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error SafeERC20FailedOperation(address token)",
]);

/**
 * The contract's own "no", or null. viem gives the same error class to an RPC
 * server that answers "internal error", so the revert data must be there.
 */
export function revertOf(err: unknown): { name?: string; reason: string } | null {
  if (!(err instanceof BaseError)) return null;
  const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(revert instanceof ContractFunctionRevertedError)) return null;
  const rpc = err.walk((e) => e instanceof RpcRequestError) as RpcRequestError | null;
  if (!(revert.raw && revert.raw !== "0x") && rpc?.code !== 3) return null;
  return { name: revert.data?.errorName, reason: revert.reason ?? revert.signature ?? "" };
}

type EventName =
  | "PaymentReceived"
  | "SubscriptionPastDue"
  | "SubscriptionCancelled"
  | "SubscriptionCreated";

/** Did this contract say so, for this subscription, in these logs? */
export function hasEvent(logs: Log[], manager: string, eventName: EventName, id?: bigint): boolean {
  return parseEventLogs({ abi: SUBSCRIPTION_MANAGER_ABI, eventName, logs }).some(
    (log) =>
      log.address.toLowerCase() === manager.toLowerCase() &&
      (id === undefined || log.args.subscriptionId === id),
  );
}
