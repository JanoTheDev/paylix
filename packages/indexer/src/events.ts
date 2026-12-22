import { type Log, parseAbi, parseEventLogs } from "viem";

type Hex = `0x${string}`;

// A wrong word here means the event is never seen, and nothing else fails. A
// test compares both lists with the ABI the contracts export.
export const VAULT_EVENTS = parseAbi([
  "event PaymentReceived(address indexed payer, address indexed merchant, address token, uint256 amount, uint256 fee, bytes32 productId, bytes32 customerId, uint256 timestamp)",
]);

export const MANAGER_EVENTS = parseAbi([
  "event SubscriptionCreated(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant, address token, uint256 amount, uint256 interval, bytes32 productId, bytes32 customerId)",
  "event PaymentReceived(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant, address token, uint256 amount, uint256 fee, uint256 timestamp)",
  "event SubscriptionPastDue(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant)",
  "event SubscriptionCancelled(uint256 indexed subscriptionId)",
  "event SubscriptionWalletUpdated(uint256 indexed subscriptionId, address indexed oldSubscriber, address indexed newSubscriber)",
]);

export interface PaymentArgs {
  payer: Hex;
  merchant: Hex;
  token: Hex;
  amount: bigint;
  fee: bigint;
  customerId: Hex;
}

/** The first charge, which the contract takes while it creates a subscription. */
export interface FirstCharge {
  amount: bigint;
  fee: bigint;
  timestamp: bigint;
  /** Null when the event was kept without its charge: then unknown. */
  logIndex: number | null;
}

export interface CreatedArgs {
  subscriptionId: bigint;
  subscriber: Hex;
  merchant: Hex;
  token: Hex;
  amount: bigint;
  interval: bigint;
  customerId: Hex;
  /** Missing on events kept by an older version. */
  charge?: FirstCharge;
}

export interface ChargedArgs {
  subscriptionId: bigint;
  subscriber: Hex;
  merchant: Hex;
  token: Hex;
  amount: bigint;
  fee: bigint;
  timestamp: bigint;
}

type EventArgs = {
  PaymentReceived: PaymentArgs;
  SubscriptionCreated: CreatedArgs;
  SubscriptionPaymentReceived: ChargedArgs;
  SubscriptionPastDue: { subscriptionId: bigint };
  SubscriptionCancelled: { subscriptionId: bigint };
  SubscriptionWalletUpdated: { subscriptionId: bigint; newSubscriber: Hex };
};
export type EventType = keyof EventArgs;

const EVENT_TYPES: Record<EventType, true> = {
  PaymentReceived: true,
  SubscriptionCreated: true,
  SubscriptionPaymentReceived: true,
  SubscriptionPastDue: true,
  SubscriptionCancelled: true,
  SubscriptionWalletUpdated: true,
};
export const isEventType = (type: string): type is EventType => Object.hasOwn(EVENT_TYPES, type);

/** One event of a Paylix contract. The type is also `unmatched_events.event_type`. */
export type ChainEvent<T extends EventType = EventType> = {
  [K in T]: {
    type: K;
    args: EventArgs[K];
    networkKey: string;
    livemode: boolean;
    /** The contract that said so. */
    contract: Hex;
    txHash: Hex;
    blockNumber: bigint | null;
    logIndex: number | null;
  };
}[T];

/**
 * Turns the logs of one deployment into events, in chain order. The charge a
 * contract takes while it creates a subscription becomes part of that creation.
 */
export function decodeLogs(
  logs: Log[],
  source: {
    networkKey: string;
    livemode: boolean;
    paymentVault: Hex;
    retiredPaymentVaults: Hex[];
  },
): ChainEvent[] {
  const vaults = [source.paymentVault, ...source.retiredPaymentVaults].map((address) =>
    address.toLowerCase(),
  );
  const isVault = (log: Log) => vaults.includes(log.address.toLowerCase());
  const decoded = [
    ...parseEventLogs({ abi: VAULT_EVENTS, logs: logs.filter(isVault) }).map((log) => ({
      log,
      type: "PaymentReceived" as EventType,
    })),
    ...parseEventLogs({ abi: MANAGER_EVENTS, logs: logs.filter((log) => !isVault(log)) }).map(
      (log) => ({
        log,
        type: (log.eventName === "PaymentReceived"
          ? "SubscriptionPaymentReceived"
          : log.eventName) as EventType,
      }),
    ),
  ];

  const events = decoded
    .filter(({ log }) => log.transactionHash !== null)
    .map(
      ({ log, type }) =>
        ({
          type,
          args: { ...log.args },
          networkKey: source.networkKey,
          livemode: source.livemode,
          contract: log.address,
          txHash: log.transactionHash,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
        }) as ChainEvent,
    )
    .sort(
      (a, b) =>
        Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n)) ||
        (a.logIndex ?? 0) - (b.logIndex ?? 0),
    );

  const firstCharges = new Set<ChainEvent>();
  for (const created of events) {
    if (created.type !== "SubscriptionCreated") continue;
    const charge = events.find(
      (event) =>
        event.type === "SubscriptionPaymentReceived" &&
        event.txHash === created.txHash &&
        event.contract === created.contract &&
        event.args.subscriptionId === created.args.subscriptionId,
    ) as ChainEvent<"SubscriptionPaymentReceived"> | undefined;
    if (!charge) continue;
    firstCharges.add(charge);
    const { amount, fee, timestamp } = charge.args;
    created.args.charge = { amount, fee, timestamp, logIndex: charge.logIndex };
  }
  return events.filter((event) => !firstCharges.has(event));
}

/** JSON has no bigint; amounts become strings and `reviveArgs` turns them back. */
export function storeArgs(event: ChainEvent): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(event.args, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  );
}

const BIGINT_ARGS = new Set(["subscriptionId", "amount", "fee", "interval", "timestamp"]);

export function reviveArgs(stored: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(stored).map(([key, value]) => {
      if (BIGINT_ARGS.has(key)) return [key, BigInt(value as string)];
      if (key === "charge" && value) return [key, reviveArgs(value as Record<string, unknown>)];
      return [key, value];
    }),
  );
}
