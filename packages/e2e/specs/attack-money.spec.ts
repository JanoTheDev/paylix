/** Buyers who try to pay less, get something twice, or spend the server's gas. */
import { type Address, parseAbi } from "viem";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Buyer, createBuyer } from "../src/buyer";
import { labTokenAbi, write } from "../src/contracts";
import { labAccount } from "../src/env";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { hashId } from "../src/sign";

const permitAbi = parseAbi(["function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)"]);
const DAY = 86_400n;

let lab: Lab;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "attack-money" });
  shop = await createMerchant(lab);
});
afterAll(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});

const gasFor = (address: Address) => lab.live.client.setBalance({ address, value: 10n ** 18n });
const ready = async (product: string, customerId?: string, buyer?: Buyer) => {
  const who = buyer ?? (await createBuyer(lab));
  const checkout = await shop.checkout(product, { token: "USDC", customerId });
  await who.open(checkout);
  return { buyer: who, checkout };
};
/** Transactions the server's own wallet has sent so far. */
const relayed = () => lab.live.client.getTransactionCount({ address: labAccount("relayer").address, blockTag: "pending" });

describe("signatures", () => {
  test.each([
    ["a payment", {}, "vault"],
    ["a subscription", { every: "monthly" }, "manager"],
  ] as const)("a thief who sends the approval of %s first stops nothing", async (_, plan, contract) => {
    const { buyer, checkout } = await ready(await shop.product(plan));
    const thief = await createBuyer(lab);
    await gasFor(thief.address);
    const signed = (await buyer.sign(checkout)) as unknown as Record<string, string>;
    await write(lab.live.client, thief.account, lab.live.tokens.USDC, permitAbi, "permit", [
      buyer.address, lab.live[contract], BigInt(signed.permitValue), BigInt(signed.deadline), Number(signed.v), signed.r, signed.s,
    ]);
    const answer = await buyer.relay(checkout, signed);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(990_000_000n);
  });

  test("a stranger who saw a signature cannot send it to the contract", async () => {
    const { buyer, checkout } = await ready(await shop.product());
    const thief = await createBuyer(lab);
    await gasFor(thief.address);
    const signed = (await buyer.sign(checkout)) as unknown as Record<string, string>;
    // With the approval on chain, only the vault itself may move the money.
    await write(lab.live.client, thief.account, lab.live.tokens.USDC, permitAbi, "permit", [
      buyer.address, lab.live.vault, BigInt(signed.permitValue), BigInt(signed.deadline), Number(signed.v), signed.r, signed.s,
    ]);
    const transferFrom = parseAbi(["function transferFrom(address,address,uint256)"]);
    await expect(write(lab.live.client, thief.account, lab.live.tokens.USDC, transferFrom, "transferFrom", [buyer.address, thief.address, 10_000_000n])).rejects.toThrow();
    // Paying the vault takes it from the thief's own wallet.
    await expect(write(lab.live.client, thief.account, lab.live.vault, lab.abi.vault, "createPayment", [
      lab.live.tokens.USDC, thief.address, 10_000_000n, hashId("x"), hashId(checkout),
    ])).rejects.toThrow();
    expect(await buyer.balance()).toBe(1_000_000_000n);
  });
});

describe("paying less", () => {
  test("a subscription made on the contract itself needs the shop's price, period, wallet and coin", async () => {
    const product = await shop.product({ every: "monthly" });
    const { client, manager, tokens } = lab.live;
    const buyer = await createBuyer(lab, { USDC: "100", DAI: "100" });
    await gasFor(buyer.address);
    for (const symbol of ["USDC", "DAI"]) await write(client, buyer.account, tokens[symbol], labTokenAbi, "approve", [manager, 10n ** 20n]);
    const price = 10_000_000n;
    const tries: [string, Address, Address, bigint, bigint][] = [
      ["cheaper", tokens.USDC, shop.wallet, 1000n, 30n * DAY],
      ["a hair cheaper", tokens.USDC, shop.wallet, price - 1n, 30n * DAY],
      ["once in ten years", tokens.USDC, shop.wallet, price, 3650n * DAY],
      ["to oneself", tokens.USDC, buyer.address, price, 30n * DAY],
      ["worthless coin", tokens.DAI, shop.wallet, price, 30n * DAY],
    ];
    const checkouts: string[] = [];
    for (const [, token, merchant, amount, interval] of tries) {
      const { checkout } = await ready(product, undefined, buyer);
      checkouts.push(checkout);
      await write(client, buyer.account, manager, lab.abi.manager, "createSubscription", [token, merchant, amount, interval, hashId(product), hashId(checkout)]);
    }
    await lab.indexed(lab.live);
    for (const [i, checkout] of checkouts.entries()) expect((await shop.session(checkout)).status, tries[i][0]).not.toBe("completed");
    expect((await shop.subscriptions()).filter((s) => s.subscriber_address.toLowerCase() === buyer.address.toLowerCase())).toEqual([]);
  });
});

describe("all at once", () => {
  test("a link for one order sells one", async () => {
    const link = await shop.paymentLink(await shop.product(), { token: "USDC", max: 1 });
    const buyers = await Promise.all(Array.from({ length: 6 }, () => createBuyer(lab)));
    const checkouts: string[] = [];
    for (const buyer of buyers) {
      const checkout = await shop.openLink(link);
      await buyer.open(checkout);
      checkouts.push(checkout);
    }
    expect(new Set(checkouts).size).toBe(6);
    const signed = await Promise.all(buyers.map((b, i) => b.sign(checkouts[i])));
    const answers = await Promise.all(buyers.map((b, i) => b.relay(checkouts[i], signed[i])));
    expect(answers.filter((a) => a.status === 200), JSON.stringify(answers.map((a) => a.body))).toHaveLength(1);
  });

  test("a wallet gets one trial of a plan, under any name", async () => {
    const plan = await shop.product({ every: "monthly", trialDays: 7 });
    const buyer = await createBuyer(lab);
    const names = ["one", "two", "three", "four"];
    const tries = [];
    for (const name of names) {
      const { checkout } = await ready(plan, name, buyer);
      await buyer.details(checkout, { email: `${name}@buyer.test` });
      tries.push(checkout);
    }
    const signed = await Promise.all(tries.map((c) => buyer.sign(c)));
    const answers = await Promise.all(tries.map((c, i) => buyer.relay(c, signed[i])));
    expect(answers.filter((a) => a.body.trial), JSON.stringify(answers.map((a) => a.body))).toHaveLength(1);
    const trials = (await shop.subscriptions()).filter((s) => s.product_id === plan && s.status === "trialing");
    expect(trials).toHaveLength(1);
    expect(await buyer.balance()).toBe(1_000_000_000n);
  });

  test("refunds sent together never add up to more than was paid", async () => {
    const { buyer, checkout } = await ready(await shop.product());
    expect((await buyer.relay(checkout, await buyer.sign(checkout))).status).toBe(200);
    await buyer.completed(checkout);
    const id = (await shop.session(checkout)).payment_id;
    await gasFor(shop.wallet);
    const transfer = async (amount: bigint) =>
      (await write(lab.live.client, shop.account, lab.live.tokens.USDC, labTokenAbi, "transfer", [buyer.address, amount])).transactionHash;
    await buyer.fund("USDC", "1");
    await write(lab.live.client, labAccount("deployer"), lab.live.tokens.USDC, labTokenAbi, "mint", [shop.wallet, 100_000_000n]);
    const [first, second] = [await transfer(6_000_000n), await transfer(6_000_000n)];
    const answers = await Promise.all([first, first, first, second, second].map((txHash) => shop.api("POST", `/api/payments/${id}/refund`, { amount: 600, txHash })));
    expect(answers.filter((a) => a.status === 201), JSON.stringify(answers.map((a) => a.body))).toHaveLength(1);
    const [payment] = await lab.sql`SELECT refunded_cents FROM payments WHERE id = ${id}`;
    expect(payment.refunded_cents).toBe(600);
  });
});

describe("the server's gas", () => {
  test("a wallet that cannot pay costs no transaction", async () => {
    const product = await shop.product();
    const plan = await shop.product({ every: "monthly" });
    const before = await relayed();
    const refused: number[] = [];
    for (const what of [product, plan]) {
      // Signs with money, and has moved it before the server looks.
      const { buyer, checkout } = await ready(what);
      const signed = await buyer.sign(checkout);
      await buyer.empty();
      for (let i = 0; i < 3; i++) refused.push((await buyer.relay(checkout, signed)).status);

      // Money that the coin's issuer has frozen.
      const frozen = await ready(what);
      const own = await frozen.buyer.sign(frozen.checkout);
      await write(lab.live.client, labAccount("deployer"), lab.live.tokens.USDC, labTokenAbi, "setBlocked", [frozen.buyer.address, true]);
      refused.push((await frozen.buyer.relay(frozen.checkout, own)).status);
    }
    expect(refused.filter((status) => status < 400)).toEqual([]);
    expect(await relayed()).toBe(before);
  });
});

describe("the customer portal", () => {
  test("the link of one customer opens nothing of another", async () => {
    const plan = await shop.product({ every: "monthly" });
    const people = await Promise.all(["portal-a", "portal-b"].map(async (name) => {
      const { buyer, checkout } = await ready(plan, name);
      await buyer.relay(checkout, await buyer.sign(checkout));
      await buyer.completed(checkout);
      const session = await shop.session(checkout);
      const [row] = await lab.sql`SELECT id FROM customers WHERE organization_id = ${shop.org} AND customer_id = ${name}`;
      const link = await shop.api("GET", `/api/customers/${row.id}/portal-url`);
      const url = new URL(link.body.url);
      return { buyer, id: row.id as string, token: url.searchParams.get("token") as string, payment: session.payment_id, subscription: session.subscription_id };
    }));
    const [thief, victim] = people;
    const state = () => lab.sql`SELECT row_to_json(s) AS s FROM subscriptions s WHERE id = ${victim.subscription}`;
    const before = await state();
    const { http } = thief.buyer;
    const mine = { customerId: thief.id, token: thief.token };
    const actions = ["cancel-at-period-end", "cancel-subscription", "cancel-trial", "change-subscription", "pause-subscription", "pay-now", "resume-schedule", "resume-subscription"];
    for (const action of actions) {
      const fields = { subscriptionId: victim.subscription, productId: plan, newWallet: thief.buyer.address };
      const own = await http("POST", `/api/portal/${action}`, { ...mine, ...fields });
      expect([400, 404], `${action} ${JSON.stringify(own.body)}`).toContain(own.status);
      expect((await http("POST", `/api/portal/${action}`, { customerId: victim.id, token: thief.token, ...fields })).status, action).toBe(401);
    }
    expect((await http("POST", "/api/portal/refund-requests", { ...mine, paymentId: victim.payment, amount: 100 })).status).toBe(404);
    expect((await http("GET", `/api/portal/subscriptions/${victim.subscription}/backup-payer?${new URLSearchParams(mine)}`)).status).toBe(404);

    // Adding a backup wallet costs the server gas each time.
    const soon = Math.floor(lab.now().getTime() / 1000) + 600;
    const junk = `0x${"1".repeat(130)}`;
    const backup = () => http("POST", `/api/portal/subscriptions/${thief.subscription}/backup-payer`, {
      ...mine, backup: victim.buyer.address, subscriberAuthSig: junk, authDeadline: soon, backupConsentSig: junk, maxAmount: "10000000",
      consentDeadline: soon, permitValue: "10000000", permitDeadline: soon, v: 27, r: `0x${"1".repeat(64)}`, s: `0x${"1".repeat(64)}`,
    });
    const answers: number[] = [];
    for (let i = 0; i < 11; i++) answers.push((await backup()).status);
    expect(answers.slice(0, 10).every((status) => status === 409 || status === 502), answers.join()).toBe(true);
    expect(answers[10]).toBe(429);

    // Tokens made longer, for somebody else, or of another kind.
    const [id, until, mac] = Buffer.from(thief.token, "base64url").toString().split(".");
    const forge = (...parts: string[]) => Buffer.from(parts.join(".")).toString("base64url");
    const unsubscribe = Buffer.from(`${victim.id}.${until}.${mac}`).toString("base64url");
    for (const token of [forge(victim.id, until, mac), forge(id, `${until}0`, mac), forge(victim.id, until, ""), forge(victim.id, until, "0".repeat(64)), unsubscribe, "", "null"]) {
      const { status } = await http("GET", `/api/portal/invoices?${new URLSearchParams({ customerId: victim.id, token })}`);
      expect(status, token).toBe(401);
    }
    expect(await state()).toEqual(before);
  });
});
