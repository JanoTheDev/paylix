import managerAbi from "../../../contracts/abi/SubscriptionManager.json";
import vaultAbi from "../../../contracts/abi/PaymentVault.json";
import { type Abi, encodeAbiParameters, encodeEventTopics, type Log, toEventSelector } from "viem";
import { describe, expect, it } from "vitest";
import { decodeLogs, MANAGER_EVENTS, reviveArgs, storeArgs, VAULT_EVENTS } from "../events";

type AbiEvent = Extract<Abi[number], { type: "event" }>;
const shape = (event: AbiEvent) => ({
  selector: toEventSelector(event),
  inputs: event.inputs.map(({ name, type, indexed }) => ({ name, type, indexed: !!indexed })),
});
const exported = (abi: unknown, name: string) =>
  (abi as Abi).find((item): item is AbiEvent => item.type === "event" && item.name === name);

describe("the events the listener asks for", () => {
  it.each([
    ...VAULT_EVENTS.map((event) => ["PaymentVault", vaultAbi, event] as const),
    ...MANAGER_EVENTS.map((event) => ["SubscriptionManager", managerAbi, event] as const),
  ])("%s emits them exactly like this", (_contract, abi, event) => {
    const real = exported(abi, event.name);
    expect(real, event.name).toBeDefined();
    expect(shape(event)).toEqual(shape(real!));
  });
});

const VAULT = `0x${"a1".repeat(20)}` as const;
const MANAGER = `0x${"b2".repeat(20)}` as const;
const RETIRED_VAULT = `0x${"a0".repeat(20)}` as const;
const RETIRED = `0x${"b3".repeat(20)}` as const;
const A = `0x${"01".repeat(20)}` as const;
const B = `0x${"02".repeat(20)}` as const;
const source = { networkKey: "base", livemode: true, paymentVault: VAULT, retiredPaymentVaults: [RETIRED_VAULT] };

function log(
  abi: Abi,
  name: string,
  address: string,
  args: Record<string, unknown>,
  at: { block?: bigint; index: number; tx?: string },
): Log {
  const event = abi.find((item): item is AbiEvent => item.type === "event" && item.name === name)!;
  const rest = event.inputs.filter((input) => !input.indexed);
  return {
    address: address as `0x${string}`,
    topics: encodeEventTopics({ abi, eventName: name, args } as never) as never,
    data: encodeAbiParameters(rest, rest.map((input) => args[input.name!]) as never),
    blockNumber: at.block ?? 10n,
    logIndex: at.index,
    transactionHash: (at.tx ?? `0x${"aa".repeat(32)}`) as `0x${string}`,
    transactionIndex: 0,
    blockHash: `0x${"bb".repeat(32)}`,
    removed: false,
  };
}

const charge = (id: bigint, at: Parameters<typeof log>[4], address: string = MANAGER) =>
  log(
    MANAGER_EVENTS,
    "PaymentReceived",
    address,
    {
      subscriptionId: id,
      subscriber: A,
      merchant: B,
      token: A,
      amount: 8n,
      fee: 1n,
      timestamp: 1_700_000_000n,
    },
    at,
  );
const created = (id: bigint, at: Parameters<typeof log>[4]) =>
  log(
    MANAGER_EVENTS,
    "SubscriptionCreated",
    MANAGER,
    {
      subscriptionId: id,
      subscriber: A,
      merchant: B,
      token: A,
      amount: 10n,
      interval: 60n,
      productId: `0x${"00".repeat(32)}`,
      customerId: `0x${"cc".repeat(32)}`,
    },
    at,
  );

describe("decodeLogs", () => {
  it("folds the first charge into the creation it belongs to", () => {
    const events = decodeLogs([charge(7n, { index: 4 }), created(7n, { index: 5 })], source);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "SubscriptionCreated",
      args: { amount: 10n, charge: { amount: 8n, fee: 1n, timestamp: 1_700_000_000n, logIndex: 4 } },
    });
  });

  it("keeps a renewal that shares the transaction with another creation", () => {
    const events = decodeLogs(
      [charge(3n, { index: 1 }), charge(7n, { index: 4 }), created(7n, { index: 5 })],
      source,
    );
    expect(events.map((event) => event.type)).toEqual([
      "SubscriptionPaymentReceived",
      "SubscriptionCreated",
    ]);
  });

  it("orders by chain position and names the contract that spoke", () => {
    const events = decodeLogs(
      [
        charge(2n, { block: 12n, index: 0 }, RETIRED),
        charge(1n, { block: 11n, index: 9, tx: `0x${"ab".repeat(32)}` }),
      ],
      source,
    );
    expect(events.map((event) => [event.blockNumber, event.contract.toLowerCase()])).toEqual([
      [11n, MANAGER],
      [12n, RETIRED],
    ]);
  });

  it("does not take a vault payment for a renewal", () => {
    const payment = log(
      VAULT_EVENTS,
      "PaymentReceived",
      VAULT,
      {
        payer: A,
        merchant: B,
        token: A,
        amount: 5n,
        fee: 1n,
        productId: `0x${"00".repeat(32)}`,
        customerId: `0x${"cc".repeat(32)}`,
        timestamp: 1n,
      },
      { index: 0 },
    );
    expect(decodeLogs([payment], source)[0]).toMatchObject({ type: "PaymentReceived" });
    const old = { ...payment, address: RETIRED_VAULT };
    expect(decodeLogs([old], source)[0]).toMatchObject({
      type: "PaymentReceived",
      contract: RETIRED_VAULT,
    });
  });

  it("survives being stored as JSON", () => {
    const [event] = decodeLogs([charge(7n, { index: 4 }), created(7n, { index: 5 })], source);
    const { charge: first } = event.args as { charge: object };
    expect(reviveArgs(storeArgs(event))).toEqual({
      ...event.args,
      charge: { ...first, logIndex: 4 },
    });
  });
});
