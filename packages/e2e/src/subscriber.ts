/** What most subscription specs start with. */
import { type Buyer, createBuyer } from "./buyer";
import { waitFor } from "./contracts";
import type { Lab, LabChain } from "./lab";
import type { Merchant } from "./merchant";

export const DAY = 86_400;
export const MONTH = 30 * DAY;

/** A buyer with a running monthly subscription of 10 USDC. */
export async function subscribed(shop: Merchant, options: { buyer?: Buyer; coupon?: string } = {}) {
  const buyer = options.buyer ?? (await createBuyer(shop.lab));
  const product = await shop.product({ every: "monthly" });
  const checkout = await shop.checkout(product, { token: "USDC", customerId: `customer-${buyer.id}` });
  await buyer.open(checkout);
  if (options.coupon) await buyer.coupon(checkout, options.coupon);
  await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
  await buyer.pay(checkout);
  await buyer.completed(checkout);
  const id = (await shop.subscriptions()).filter((s) => s.subscriber_address.toLowerCase() === buyer.address.toLowerCase()).at(-1)!.id;
  return { buyer, product, checkout, id: id as string, customerId: `customer-${buyer.id}` };
}

export const paid = (shop: Merchant, count: number, timeoutMs = 20_000) =>
  waitFor(`${count} payments`, async () => (await shop.payments()).length >= count, timeoutMs);
export const status = (shop: Merchant, wanted: string, timeoutMs = 20_000) =>
  waitFor(`the subscription to be ${wanted}`, async () => {
    const [sub] = await shop.subscriptions();
    return sub?.status === wanted && sub;
  }, timeoutMs);

/**
 * After a trial's first payment. The converter holds the row until it has its
 * receipt, then for one more minute; a jump before that counts the minute from the new date.
 */
export const converted = (shop: Merchant) =>
  waitFor("the converter to finish", async () => {
    const [sub] = await shop.subscriptions();
    return sub.status === "active" && (sub.charge_lease_until?.getTime() ?? 0) - shop.lab.now().getTime() <= 60_000;
  });

/** The subscription as the contract has it. */
export async function onChain(shop: Merchant, id: string, chain: LabChain = shop.chain) {
  const sub = (await shop.subscriptions()).find((s) => s.id === id)!;
  const names = (shop.lab.abi.manager.find((e) => e.type === "function" && e.name === "subscriptions") as unknown as { outputs: { name: string }[] }).outputs;
  const values = (await chain.client.readContract({
    address: chain.manager, abi: shop.lab.abi.manager, functionName: "subscriptions", args: [BigInt(sub.on_chain_id)],
  })) as unknown[];
  const read = Object.fromEntries(names.map(({ name }, i) => [name, values[i]]));
  return {
    status: ["none", "active", "past_due", "cancelled"][Number(read.status)],
    nextChargeDate: new Date(Number(read.nextChargeDate) * 1000),
    amount: read.amount as bigint,
  };
}

/** Moves on by whole periods and lets the keeper have its say. */
export async function pass(shop: Merchant, periods: number) {
  await shop.lab.advance(periods * MONTH + 5);
  await new Promise((r) => setTimeout(r, 4000));
  await shop.lab.indexed(shop.chain);
}

/** Stops the next transaction on its way to the live chain until `release`. */
export function holdNextSend({ live: { rpc } }: Lab) {
  let release = () => {};
  const free = new Promise<void>((r) => { release = r; });
  const held = new Promise<void>((sent) => {
    rpc.before = async (calls) => {
      if (!calls.some((c) => c.method === "eth_sendRawTransaction")) return;
      rpc.before = null;
      sent();
      await free;
    };
  });
  return { held, release };
}
