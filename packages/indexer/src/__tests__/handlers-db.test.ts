import {
  auditLogs,
  checkoutSessions,
  couponRedemptions,
  coupons,
  customers,
  invoices,
  merchantProfiles,
  paymentLinks,
  paymentRequests,
  payments,
  subscriptions,
} from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  creationFor,
  db,
  event,
  HAS_DB,
  hex,
  makeSession,
  makeSubscription,
  makeTeam,
  MANAGER,
  MONTH,
  paymentFor,
  reloadSession,
  reloadSubscription,
  state,
  type Team,
  USDC,
  webhooksOf,
} from "./setup-db";
import type { ChainEvent } from "../events";
import { handleEvent } from "../handlers";
import { hashSessionId } from "../session-match";

let team: Team;
const paymentsOf = (id: string) =>
  db.select().from(payments).where(eq(payments.organizationId, id)).orderBy(payments.createdAt);
const invoicesOf = (id: string) =>
  db.select().from(invoices).where(eq(invoices.organizationId, id)).orderBy(invoices.number);
const at = (iso: string) => BigInt(Date.parse(iso) / 1000);
const kinds = () => state.mails.map((mail) => mail.kind);

function signedTrial(session: { id: string; amount: bigint }, wallet: string) {
  return {
    permit: { deadline: 1, v: 27, r: hex(32), s: hex(32) },
    intent: {
      signature: hex(65),
      merchantId: wallet,
      amount: session.amount.toString(),
      interval: MONTH,
      customerIdBytes: hashSessionId(session.id),
    },
  } as unknown as NonNullable<typeof subscriptions.$inferInsert.pendingPermitSignature>;
}

describe.skipIf(!HAS_DB)("events against Postgres", () => {
  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    team = await makeTeam();
    state.mails.length = 0;
    state.chain = {};
  });

  describe("a one-time payment", () => {
    it("completes its order once, however often it is read", async () => {
      const session = await makeSession(team);
      const paid = paymentFor(session);
      expect(await handleEvent(paid)).toEqual({ done: true });
      expect(await handleEvent(paid)).toEqual({ done: true });

      const [payment, ...more] = await paymentsOf(team.id);
      expect(more).toEqual([]);
      expect(payment).toMatchObject({ amount: 1000, fee: 5, logIndex: 3, livemode: false });
      expect(await reloadSession(session.id)).toMatchObject({
        status: "completed",
        paymentId: payment.id,
      });
      const sent = await webhooksOf(team);
      expect(sent.map((hook) => hook.event).sort()).toEqual(["invoice.issued", "payment.confirmed"]);
      expect(sent.find((hook) => hook.event === "payment.confirmed")?.data).toMatchObject({
        checkoutId: session.id,
        customerId: session.customerId,
        amount: 1000,
        metadata: { orderId: "order_42" },
      });
      expect(sent.find((hook) => hook.event === "invoice.issued")?.data.hostedUrl).toMatch(
        /^https:\/\/pay\.example\.com\/i\/\w/,
      );
    });

    it("is recorded once when two readers see it at the same moment", async () => {
      const paid = paymentFor(await makeSession(team));
      await Promise.all([handleEvent(paid), handleEvent(paid)]);
      expect(await paymentsOf(team.id)).toHaveLength(1);
      expect(await invoicesOf(team.id)).toHaveLength(1);
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
      ["one unit for the whole order", { amount: 1n }, {}],
      ["a worthless token", { token: `0x${"99".repeat(20)}` }, {}],
      ["another merchant's wallet", { merchant: hex(20) }, {}],
      ["another network", {}, { networkKey: "sepolia" }],
    ])("does not settle an order with %s", async (_name, args, values) => {
      const session = await makeSession(team);
      const outcome = await handleEvent(paymentFor(session, args, values));
      expect(outcome).toMatchObject({ done: false, final: true, organizationId: team.id });
      expect((await reloadSession(session.id)).status).toBe("viewed");
      expect(await paymentsOf(team.id)).toEqual([]);
    });

    it("does not settle a live order with test money", async () => {
      const live = await makeTeam(true);
      const session = await makeSession(live);
      const outcome = await handleEvent(paymentFor(session));
      expect(outcome).toMatchObject({ done: false, final: true });
      expect((await reloadSession(session.id)).status).toBe("viewed");
    });

    it.each(["expired", "abandoned"] as const)("still settles an order that is %s", async (status) => {
      const session = await makeSession(team, { status, expiresAt: new Date(0) });
      expect(await handleEvent(paymentFor(session))).toEqual({ done: true });
      expect((await reloadSession(session.id)).status).toBe("completed");
    });

    it("finds an order from before the hash was stored", async () => {
      const session = await makeSession(team, { customerIdHash: null });
      expect(await handleEvent(paymentFor(session))).toEqual({ done: true });
    });

    it("reports a second payment of the same order", async () => {
      const session = await makeSession(team);
      await handleEvent(paymentFor(session));
      expect(await handleEvent(paymentFor(session))).toMatchObject({
        done: false,
        final: true,
        reason: "This order was already paid",
      });
      expect(await paymentsOf(team.id)).toHaveLength(1);
    });

    it("records two orders paid in one transaction", async () => {
      const txHash = hex(32);
      const block = { txHash, blockNumber: 77n };
      const [a, b] = [await makeSession(team), await makeSession(team)];
      await handleEvent(paymentFor(a, {}, { ...block, logIndex: 1 }));
      await handleEvent(paymentFor(b, {}, { ...block, logIndex: 5 }));
      expect(await paymentsOf(team.id)).toHaveLength(2);
      expect((await reloadSession(b.id)).status).toBe("completed");
    });

    it("knows a transaction that was mined again in another block", async () => {
      const session = await makeSession(team);
      const paid = paymentFor(session, {}, { blockNumber: 50n, logIndex: 4 });
      await handleEvent(paid);
      expect(await handleEvent({ ...paid, blockNumber: 51n, logIndex: 9 })).toEqual({ done: true });
      expect(await paymentsOf(team.id)).toHaveLength(1);
    });

    it("settles the bill it was made for, once", async () => {
      const [bill] = await db
        .insert(paymentRequests)
        .values({
          organizationId: team.id,
          livemode: false,
          tokenHash: hex(32),
          lines: [],
          subtotalAmount: 10_000_000n,
          amount: 10_000_000n,
          networkKey: "base-sepolia",
          tokenSymbol: "USDC",
        })
        .returning();
      const session = await makeSession(team, { paymentRequestId: bill.id });
      const second = await makeSession(team, { paymentRequestId: bill.id });
      await handleEvent(paymentFor(session));
      await handleEvent(paymentFor(second));
      const [first] = await paymentsOf(team.id);
      const [after] = await db.select().from(paymentRequests).where(eq(paymentRequests.id, bill.id));
      expect(after).toMatchObject({
        status: "paid",
        paymentId: first.id,
        customerId: first.customerId,
      });
      const paidHooks = (await webhooksOf(team)).filter(
        (hook) => hook.event === "payment_request.paid",
      );
      expect(paidHooks).toHaveLength(1);
      expect(await paymentsOf(team.id)).toHaveLength(2);
    });

    it("writes the audit row in the right mode", async () => {
      const live = await makeTeam(true);
      const session = await makeSession(live);
      await handleEvent(paymentFor(session, {}, { livemode: true }));
      await vi.waitFor(async () => {
        const [row] = await db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.organizationId, live.id));
        expect(row).toMatchObject({ action: "payment.confirmed", livemode: true });
      });
    });
  });

  describe("the invoice", () => {
    it("shows the tax inside what was paid, never on top", async () => {
      const session = await makeSession(team, {
        amount: 11_900_000n,
        taxAmount: 1_900_000n,
        taxRateBps: 1900,
        taxLabel: "VAT 19%",
      });
      await handleEvent(paymentFor(session));
      const [invoice] = await invoicesOf(team.id);
      expect(invoice).toMatchObject({
        subtotalCents: 1000,
        taxCents: 190,
        totalCents: 1190,
        taxLabel: "VAT 19%",
        currency: "USDC",
      });
      const [payment] = await paymentsOf(team.id);
      expect(payment).toMatchObject({ amount: 1190, subtotalCents: 1000, taxCents: 190 });
    });

    it("gives parallel payments different numbers and counts test mode apart", async () => {
      const sessions = await Promise.all(Array.from({ length: 6 }, () => makeSession(team)));
      await Promise.all(sessions.map((session) => handleEvent(paymentFor(session))));
      const numbers = (await invoicesOf(team.id)).map((invoice) => invoice.number);
      expect(new Set(numbers).size).toBe(6);
      const [profile] = await db
        .select()
        .from(merchantProfiles)
        .where(eq(merchantProfiles.organizationId, team.id));
      expect(profile).toMatchObject({ testInvoiceCounter: 6, invoiceSequence: 0 });
    });
  });

  describe("a new subscription", () => {
    it("takes its dates and first payment from the chain", async () => {
      const session = await makeSession(team, { type: "subscription" });
      const timestamp = at("2026-01-10T12:00:00Z");
      const created = creationFor(session, {
        charge: { amount: session.amount, fee: 50_000n, timestamp, logIndex: 2 },
      });
      expect(await handleEvent(created)).toEqual({ done: true });
      expect(await handleEvent(created)).toEqual({ done: true });

      const { subscriptionId } = await reloadSession(session.id);
      expect(await reloadSubscription(subscriptionId!)).toMatchObject({
        status: "active",
        currentPeriodStart: new Date("2026-01-10T12:00:00Z"),
        nextChargeDate: new Date("2026-02-09T12:00:00Z"),
        amount: 10_000_000n,
        contractAddress: MANAGER,
      });
      const [payment, ...more] = await paymentsOf(team.id);
      expect(more).toEqual([]);
      expect(payment).toMatchObject({ fee: 5, logIndex: 2 });
      expect(kinds()).toContain("subscription-created");
    });

    it("refuses another interval than the product's", async () => {
      const session = await makeSession(team, { type: "subscription" });
      expect(await handleEvent(creationFor(session, { interval: 60n }))).toMatchObject({
        done: false,
        final: true,
      });
    });

    it("refuses a first charge below the price", async () => {
      const session = await makeSession(team, { type: "subscription" });
      const charge = { amount: 1n, fee: 0n, timestamp: at("2026-01-10T12:00:00Z"), logIndex: 2 };
      expect(await handleEvent(creationFor(session, { charge }))).toMatchObject({
        done: false,
        final: true,
      });
      expect((await reloadSession(session.id)).status).toBe("viewed");
    });

    it("takes a coupon off the first charges and keeps the full price for later", async () => {
      const [coupon] = await db
        .insert(coupons)
        .values({
          organizationId: team.id,
          livemode: false,
          code: "HALF",
          type: "percent",
          percentOff: 50,
          duration: "once",
        })
        .returning();
      const session = await makeSession(team, {
        type: "subscription",
        amount: 6_000_000n,
        subtotalAmount: 10_000_000n,
        discountAmount: 5_000_000n,
        taxAmount: 1_000_000n,
        taxRateBps: 2000,
        taxLabel: "VAT",
        appliedCouponId: coupon.id,
      });
      const charge = (amount: bigint) => ({
        amount,
        fee: 0n,
        timestamp: at("2026-01-10T12:00:00Z"),
        logIndex: 2,
      });
      const start = (amount: bigint, first: bigint) =>
        handleEvent(creationFor(session, { amount, charge: charge(first) }));
      expect(await start(6_000_000n, 6_000_000n)).toMatchObject({ done: false, final: true });
      expect(await start(12_000_000n, 1n)).toMatchObject({ done: false, final: true });
      expect(await start(12_000_000n, 6_000_000n)).toEqual({ done: true });

      const { subscriptionId } = await reloadSession(session.id);
      expect(await reloadSubscription(subscriptionId!)).toMatchObject({
        amount: 12_000_000n,
        subtotalCents: 1000,
        taxCents: 200,
      });
      const [invoice] = await invoicesOf(team.id);
      expect(invoice).toMatchObject({ totalCents: 600, taxCents: 100, subtotalCents: 500 });
    });

    it("ends the customer's failed trial, which would charge them again", async () => {
      const trial = await makeSubscription(team, {
        status: "trial_conversion_failed",
        onChainId: null,
      });
      const sending = await makeSubscription(team, {
        status: "trial_conversion_failed",
        onChainId: null,
        customerId: trial.customerId,
        trialConversionSubmittedAt: new Date(),
      });
      const session = await makeSession(team, {
        type: "subscription",
        customerId: trial.externalCustomerId,
      });
      await handleEvent(creationFor(session));
      expect(await reloadSubscription(trial.id)).toMatchObject({
        status: "cancelled",
        cancelledAt: expect.any(Date),
        pendingPermitSignature: null,
      });
      const { subscriptionId } = await reloadSession(session.id);
      expect((await reloadSubscription(subscriptionId!)).replacesSubscriptionId).toBe(trial.id);
      // Its transaction may still land; that event decides.
      expect((await reloadSubscription(sending.id)).status).toBe("trial_conversion_failed");
    });

    it("ends the customer's old one that is past due", async () => {
      const old = await makeSubscription(team, { status: "past_due" });
      const session = await makeSession(team, {
        type: "subscription",
        customerId: old.externalCustomerId,
      });
      await handleEvent(creationFor(session));
      expect((await reloadSubscription(old.id)).cancelRequestedAt).toBeInstanceOf(Date);
      const { subscriptionId } = await reloadSession(session.id);
      expect(await reloadSubscription(subscriptionId!)).toMatchObject({
        replacesSubscriptionId: old.id,
      });
    });
  });

  describe("the end of a trial", () => {
    async function makeTrial(values: Partial<typeof subscriptions.$inferInsert> = {}) {
      const session = await makeSession(team, { type: "subscription", status: "completed" });
      const subscriber = hex(20);
      const trial = await makeSubscription(team, {
        status: "trialing",
        onChainId: null,
        subscriberAddress: subscriber,
        pendingPermitSignature: signedTrial(session, team.wallet),
        ...values,
      });
      return { session, trial, subscriber };
    }

    it("activates the trial that was signed, not one of the same price", async () => {
      const other = await makeTrial();
      const mine = await makeTrial();
      const converted = creationFor(mine.session, { subscriber: mine.subscriber });
      expect(await handleEvent(converted)).toEqual({ done: true });
      expect(await handleEvent(converted)).toEqual({ done: true });
      expect((await reloadSubscription(mine.trial.id)).status).toBe("active");
      expect((await reloadSubscription(other.trial.id)).status).toBe("trialing");
      expect(await paymentsOf(team.id)).toHaveLength(1);
      expect(kinds().filter((kind) => kind === "trial-converted")).toHaveLength(1);
    });

    it("tells two trials of one wallet and one price apart", async () => {
      const [a, b] = [await makeTrial(), await makeTrial()];
      await db
        .update(subscriptions)
        .set({ subscriberAddress: a.subscriber })
        .where(eq(subscriptions.id, b.trial.id));
      await handleEvent(creationFor(b.session, { subscriber: a.subscriber }));
      expect((await reloadSubscription(b.trial.id)).status).toBe("active");
      expect((await reloadSubscription(a.trial.id)).status).toBe("trialing");
    });

    it("is not started by another contract", async () => {
      const { session, trial, subscriber } = await makeTrial();
      const elsewhere = creationFor(session, { subscriber }, { contract: hex(20) });
      expect(await handleEvent(elsewhere)).toMatchObject({ done: false, final: true });
      expect((await reloadSubscription(trial.id)).status).toBe("trialing");
    });

    it("does not book a stranger's subscription on a cancelled trial", async () => {
      const { session, trial } = await makeTrial({
        status: "cancelled",
        pendingPermitSignature: null,
      });
      await db
        .update(checkoutSessions)
        .set({ subscriptionId: trial.id })
        .where(eq(checkoutSessions.id, session.id));
      expect(await handleEvent(creationFor(session))).toMatchObject({ done: false, final: true });
      expect(await paymentsOf(team.id)).toHaveLength(0);
    });

    it("takes the discounted first charge that was signed, and no other", async () => {
      const { session, trial, subscriber } = await makeTrial();
      const signed = signedTrial(session, team.wallet);
      Object.assign(signed.intent, { discountAmount: "4000000", discountCycles: 1 });
      await db
        .update(subscriptions)
        .set({ pendingPermitSignature: signed })
        .where(eq(subscriptions.id, trial.id));
      const charge = { fee: 0n, timestamp: at("2026-01-10T12:00:00Z"), logIndex: 2 };
      const first = (amount: bigint) =>
        handleEvent(creationFor(session, { subscriber, charge: { ...charge, amount } }));
      expect(await first(5_000_000n)).toMatchObject({ done: false, final: true });
      expect(await first(6_000_000n)).toEqual({ done: true });
      expect(await paymentsOf(team.id)).toMatchObject([{ amount: 600 }]);
    });

    it("brings back a trial whose conversion was believed to have failed", async () => {
      const { session, trial, subscriber } = await makeTrial({
        status: "trial_conversion_failed",
      });
      await handleEvent(creationFor(session, { subscriber }));
      expect(await reloadSubscription(trial.id)).toMatchObject({
        status: "active",
        cancelledAt: null,
      });
    });

    it("refuses other terms than the signed ones", async () => {
      const { session, trial, subscriber } = await makeTrial();
      const outcome = await handleEvent(creationFor(session, { subscriber, amount: 1n }));
      expect(outcome).toMatchObject({ done: false, final: true, organizationId: team.id });
      expect((await reloadSubscription(trial.id)).status).toBe("trialing");
    });

    it("leaves a cancelled trial cancelled, but records the money and ends it on chain", async () => {
      const { session, trial, subscriber } = await makeTrial({
        status: "cancelled",
        pendingPermitSignature: null,
      });
      const { checkoutSessions } = await import("@paylix/db/schema");
      await db
        .update(checkoutSessions)
        .set({ subscriptionId: trial.id })
        .where(eq(checkoutSessions.id, session.id));
      expect(await handleEvent(creationFor(session, { subscriber }))).toEqual({ done: true });
      const after = await reloadSubscription(trial.id);
      expect(after.status).toBe("cancelled");
      expect(after.onChainId).not.toBeNull();
      expect(after.cancelRequestedAt).toBeInstanceOf(Date);
      expect(await paymentsOf(team.id)).toHaveLength(1);
      expect((await webhooksOf(team)).map((hook) => hook.event)).toEqual(["invoice.issued"]);
    });
  });

  describe("a renewal", () => {
    const charged = (sub: { onChainId: string | null; subscriberAddress: string }, args = {}) =>
      event("SubscriptionPaymentReceived", {
        subscriptionId: BigInt(sub.onChainId!),
        subscriber: sub.subscriberAddress,
        merchant: team.wallet,
        token: USDC,
        amount: 10_000_000n,
        fee: 50_000n,
        timestamp: at("2026-03-01T00:00:00Z"),
        ...args,
      });
    const chainSays = (status: string, next: string) => {
      state.chain = {
        status,
        nextChargeDate: new Date(next),
        interval: BigInt(MONTH),
        amount: 10_000_000n,
      };
    };

    it("moves the dates to what the chain says and clears the failures", async () => {
      const sub = await makeSubscription(team, {
        status: "past_due",
        pastDueSince: new Date(),
        chargeFailureCount: 2,
      });
      chainSays("active", "2026-03-31T00:00:00Z");
      const paid = charged(sub);
      expect(await handleEvent(paid)).toEqual({ done: true });
      expect(await handleEvent(paid)).toEqual({ done: true });
      expect(await reloadSubscription(sub.id)).toMatchObject({
        status: "active",
        nextChargeDate: new Date("2026-03-31T00:00:00Z"),
        chargeFailureCount: 0,
        pastDueSince: null,
      });
      const names = (await webhooksOf(team)).map((hook) => hook.event).sort();
      expect(names).toEqual(["invoice.issued", "subscription.charged", "subscription.reactivated"]);
    });

    it("waits a full interval when the contract lags behind", async () => {
      const sub = await makeSubscription(team);
      chainSays("active", "2026-01-15T00:00:00Z");
      await handleEvent(charged(sub));
      expect((await reloadSubscription(sub.id)).nextChargeDate).toEqual(
        new Date("2026-03-31T00:00:00Z"),
      );
    });

    it("does not take back days that a pause has added", async () => {
      const sub = await makeSubscription(team, {
        nextChargeDate: new Date("2026-02-28T00:00:00Z"),
      });
      chainSays("active", "2026-03-20T00:00:00Z");
      await handleEvent(charged(sub));
      expect((await reloadSubscription(sub.id)).nextChargeDate).toEqual(
        new Date("2026-03-30T00:00:00Z"),
      );
    });

    it("does not count a period twice when several charges are read late", async () => {
      const sub = await makeSubscription(team, {
        nextChargeDate: new Date("2026-03-01T00:00:00Z"),
      });
      chainSays("active", "2026-04-30T00:00:00Z");
      await handleEvent(charged(sub));
      await handleEvent(charged(sub, { timestamp: at("2026-03-31T00:00:00Z") }));
      expect((await reloadSubscription(sub.id)).nextChargeDate).toEqual(
        new Date("2026-04-30T00:00:00Z"),
      );
      expect(await paymentsOf(team.id)).toHaveLength(2);
    });

    it("does not add a period that our date already holds", async () => {
      const sub = await makeSubscription(team, {
        nextChargeDate: new Date("2026-03-31T00:00:00Z"),
      });
      chainSays("active", "2026-03-31T00:00:00Z");
      await handleEvent(charged(sub));
      expect((await reloadSubscription(sub.id)).nextChargeDate).toEqual(
        new Date("2026-03-31T00:00:00Z"),
      );
    });

    it("does not charge again at once after a free period", async () => {
      // One month was free, so our date is a month after the chain's. The block
      // of the charge is a few seconds behind our clock.
      const sub = await makeSubscription(team, {
        nextChargeDate: new Date("2026-03-01T00:00:05Z"),
      });
      chainSays("active", "2026-03-01T00:00:05Z");
      await handleEvent(charged(sub));
      expect((await reloadSubscription(sub.id)).nextChargeDate).toEqual(
        new Date("2026-03-31T00:00:05Z"),
      );
    });

    it("only records a charge that later ones have overtaken", async () => {
      const lease = new Date(Date.now() + 300_000);
      const before = {
        status: "past_due" as const,
        pastDueSince: new Date("2026-05-02T00:00:00Z"),
        chargeFailureCount: 2,
        lastChargeTxHash: hex(32),
        chargeLeaseUntil: lease,
        nextChargeDate: new Date("2026-04-30T00:00:00Z"),
      };
      const sub = await makeSubscription(team, before);
      chainSays("active", "2026-04-30T00:00:00Z");
      await handleEvent(charged(sub));
      expect(await reloadSubscription(sub.id)).toMatchObject({ ...before, lastPaymentId: null });
      expect(await paymentsOf(team.id)).toHaveLength(1);
      const hooks = await webhooksOf(team);
      expect(hooks.map((hook) => hook.event).sort()).toEqual([
        "invoice.issued",
        "subscription.charged",
      ]);
    });

    it("clears the note of a sent charge only when that is the one", async () => {
      const paid = hex(32);
      for (const [lastChargeTxHash, left] of [
        [paid, null],
        [hex(32), expect.any(String)],
      ] as const) {
        const sub = await makeSubscription(team, { lastChargeTxHash });
        chainSays("active", "2026-03-31T00:00:00Z");
        const now = charged(sub);
        await handleEvent(left ? now : ({ ...now, txHash: paid } as ChainEvent));
        expect((await reloadSubscription(sub.id)).lastChargeTxHash).toEqual(left);
      }
    });

    it("does not revive a cancelled subscription, but records the money", async () => {
      const sub = await makeSubscription(team, { status: "cancelled", nextChargeDate: null });
      chainSays("active", "2026-03-31T00:00:00Z");
      await handleEvent(charged(sub));
      expect(await reloadSubscription(sub.id)).toMatchObject({
        status: "cancelled",
        nextChargeDate: null,
      });
      expect(await paymentsOf(team.id)).toHaveLength(1);
    });

    it("splits the tax of a discounted charge", async () => {
      const sub = await makeSubscription(team, {
        subtotalCents: 1000,
        taxCents: 200,
        taxRateBps: 2000,
        taxLabel: "VAT",
      });
      chainSays("active", "2026-03-31T00:00:00Z");
      state.chain.amount = 12_000_000n;
      await handleEvent(charged(sub, { amount: 6_000_000n }));
      const [invoice] = await invoicesOf(team.id);
      expect(invoice).toMatchObject({ totalCents: 600, taxCents: 100, subtotalCents: 500 });
    });

    it("finds the tax of an older subscription on its checkout", async () => {
      const sub = await makeSubscription(team);
      await makeSession(team, {
        type: "subscription",
        status: "completed",
        subscriptionId: sub.id,
        taxAmount: 1_000_000n,
        taxRateBps: 1111,
        taxLabel: "VAT",
      });
      chainSays("active", "2026-03-31T00:00:00Z");
      await handleEvent(charged(sub));
      const [invoice] = await invoicesOf(team.id);
      expect(invoice).toMatchObject({ totalCents: 1000, taxCents: 100, taxLabel: "VAT" });
    });

    it("waits for a subscription that is not known yet", async () => {
      const outcome = await handleEvent(
        charged({ onChainId: "424242424242", subscriberAddress: hex(20) }),
      );
      expect(outcome).toMatchObject({ done: false });
      expect(outcome).not.toHaveProperty("final");
    });

    it("belongs to the contract that sent it", async () => {
      const sub = await makeSubscription(team);
      const foreign = { ...charged(sub), contract: hex(20) };
      expect(await handleEvent(foreign)).toMatchObject({ done: false });
    });
  });

  describe("status changes", () => {
    const about = (sub: { onChainId: string | null }) => ({ subscriptionId: BigInt(sub.onChainId!) });

    it("marks past due once and tells once", async () => {
      const sub = await makeSubscription(team);
      state.chain = { status: "past_due" };
      const due = event("SubscriptionPastDue", about(sub));
      await Promise.all([handleEvent(due), handleEvent(due)]);
      const after = await reloadSubscription(sub.id);
      expect(after.status).toBe("past_due");
      expect(after.pastDueSince).toBeInstanceOf(Date);
      expect((await webhooksOf(team)).map((hook) => hook.event)).toEqual(["subscription.past_due"]);
      expect(kinds()).toEqual(["past-due-reminder"]);
    });

    it("ignores an old past-due event once the chain is active again", async () => {
      const sub = await makeSubscription(team);
      state.chain = { status: "active" };
      await handleEvent(event("SubscriptionPastDue", about(sub)));
      expect((await reloadSubscription(sub.id)).status).toBe("active");
    });

    it("cancels once and tells once", async () => {
      const sub = await makeSubscription(team, { nextChargeDate: new Date() });
      const cancelled = event("SubscriptionCancelled", about(sub));
      await handleEvent(cancelled);
      await handleEvent(cancelled);
      expect(await reloadSubscription(sub.id)).toMatchObject({
        status: "cancelled",
        nextChargeDate: null,
      });
      expect((await webhooksOf(team)).map((hook) => hook.event)).toEqual(["subscription.cancelled"]);
    });

    it("follows a move to another wallet", async () => {
      const sub = await makeSubscription(team);
      const moved = hex(20);
      state.chain = { subscriber: moved };
      await handleEvent(
        event("SubscriptionWalletUpdated", { ...about(sub), newSubscriber: moved }),
      );
      expect((await reloadSubscription(sub.id)).subscriberAddress).toBe(moved);
    });
  });

  it("creates one customer when two orders of a new customer land together", async () => {
    const [a, b] = await Promise.all(
      [1, 2].map(() => makeSession(team, { customerId: "cust_same" })),
    );
    await Promise.all([handleEvent(paymentFor(a)), handleEvent(paymentFor(b))]);
    const rows = await db.select().from(customers).where(eq(customers.organizationId, team.id));
    expect(rows).toHaveLength(1);
    expect(await paymentsOf(team.id)).toHaveLength(2);
  });

  it("shows a deleted customer again once they pay", async () => {
    const [deleted] = await db
      .insert(customers)
      .values({
        organizationId: team.id,
        livemode: false,
        customerId: "cust_back",
        deletedAt: new Date(),
      })
      .returning();
    await handleEvent(paymentFor(await makeSession(team, { customerId: "cust_back" })));
    const rows = await db.select().from(customers).where(eq(customers.organizationId, team.id));
    expect(rows).toMatchObject([{ id: deleted.id, deletedAt: null }]);
  });

  describe("an open session, whose customer id anybody can name", () => {
    const makeLink = async () =>
      (
        await db
          .insert(paymentLinks)
          .values({ organizationId: team.id, livemode: false, productId: team.product.id, name: "L" })
          .returning()
      )[0].id;
    const customerRow = async (id: string) =>
      (await db.select().from(customers).where(eq(customers.id, id)))[0];

    it("changes nothing about a customer with another wallet", async () => {
      const [victim] = await db
        .insert(customers)
        .values({
          organizationId: team.id,
          livemode: false,
          customerId: "cust_victim",
          walletAddress: hex(20),
          deletedAt: new Date(),
        })
        .returning();
      const session = await makeSession(team, {
        customerId: "cust_victim",
        paymentLinkId: await makeLink(),
        buyerEmail: "stranger@example.com",
        buyerFirstName: "Stranger",
      });
      expect(await handleEvent(paymentFor(session))).toEqual({ done: true });
      expect(await customerRow(victim.id)).toEqual(victim);
      expect(await paymentsOf(team.id)).toMatchObject([{ customerId: victim.id }]);
    });

    it("fills in details from the customer's own wallet, but never an address", async () => {
      const wallet = hex(20);
      const [own] = await db
        .insert(customers)
        .values({
          organizationId: team.id,
          livemode: false,
          customerId: "cust_own",
          walletAddress: wallet,
        })
        .returning();
      const session = await makeSession(team, {
        customerId: "cust_own",
        paymentLinkId: await makeLink(),
        buyerEmail: "stranger@example.com",
        buyerCountry: "DE",
      });
      await handleEvent(paymentFor(session, { payer: wallet }));
      expect(await customerRow(own.id)).toMatchObject({ email: null, country: "DE" });
    });

    it("does not give an address to a wallet that paid before", async () => {
      const wallet = hex(20);
      const first = await makeSession(team, { customerId: null });
      await handleEvent(paymentFor(first, { payer: wallet }));
      const passedOn = await makeSession(team, {
        customerId: null,
        buyerEmail: "stranger@example.com",
      });
      await handleEvent(paymentFor(passedOn, { payer: wallet }));
      const rows = await db.select().from(customers).where(eq(customers.organizationId, team.id));
      expect(rows).toMatchObject([{ email: null }]);
    });

    it("takes the address that the merchant's own checkout names", async () => {
      const [known] = await db
        .insert(customers)
        .values({ organizationId: team.id, livemode: false, customerId: "cust_known" })
        .returning();
      const session = await makeSession(team, {
        customerId: "cust_known",
        buyerEmail: "own@example.com",
      });
      await handleEvent(paymentFor(session));
      expect((await customerRow(known.id)).email).toBe("own@example.com");
    });

    it("does not store an address or a wallet for a named customer that is new", async () => {
      const session = await makeSession(team, {
        customerId: "cust_new",
        paymentLinkId: await makeLink(),
        buyerEmail: "stranger@example.com",
      });
      await handleEvent(paymentFor(session));
      const [row] = await db.select().from(customers).where(eq(customers.organizationId, team.id));
      expect(row).toMatchObject({ customerId: "cust_new", email: null, walletAddress: null });
    });

    it("does not end the subscription of a customer with another wallet", async () => {
      const old = await makeSubscription(team, { status: "past_due" });
      await db
        .update(customers)
        .set({ walletAddress: hex(20) })
        .where(eq(customers.id, old.customerId));
      const session = await makeSession(team, {
        type: "subscription",
        customerId: old.externalCustomerId,
        paymentLinkId: await makeLink(),
      });
      expect(await handleEvent(creationFor(session))).toEqual({ done: true });
      expect((await reloadSubscription(old.id)).cancelRequestedAt).toBeNull();
    });
  });

  it("ends the old unpaid one of the same wallet, whoever a public checkout names", async () => {
    const wallet = hex(20);
    const customerId = `cust_${hex(6)}`;
    const first = await makeSession(team, { type: "subscription", customerId });
    const buy = async (subscriber: string) => {
      const session = await makeSession(team, {
        type: "subscription",
        customerId,
        restartedFrom: first.id,
      });
      expect(await handleEvent(creationFor(session, { subscriber }))).toEqual({ done: true });
      return reloadSubscription((await reloadSession(session.id)).subscriptionId!);
    };
    const old = await buy(wallet);
    await db.update(subscriptions).set({ status: "past_due" }).where(eq(subscriptions.id, old.id));
    await buy(hex(20));
    expect((await reloadSubscription(old.id)).cancelRequestedAt).toBeNull();
    const next = await buy(wallet);
    expect(next.replacesSubscriptionId).toBe(old.id);
    expect((await reloadSubscription(old.id)).cancelRequestedAt).toBeInstanceOf(Date);
  });

  it("keeps two customers of the merchant apart when one wallet pays for both", async () => {
    const wallet = hex(20);
    const buy = async (customerId: string) => {
      const session = await makeSession(team, { type: "subscription", customerId });
      expect(await handleEvent(creationFor(session, { subscriber: wallet }))).toEqual({ done: true });
      return reloadSubscription((await reloadSession(session.id)).subscriptionId!);
    };
    const a = await buy(`cust_${hex(6)}`);
    await db.update(subscriptions).set({ status: "past_due" }).where(eq(subscriptions.id, a.id));
    const b = await buy(`cust_${hex(6)}`);
    expect(b.replacesSubscriptionId).toBeNull();
    expect((await reloadSubscription(a.id)).cancelRequestedAt).toBeNull();
  });

  describe("a checkout that replaces a subscription", () => {
    it("ends exactly that one, also of another product, and says why", async () => {
      const old = await makeSubscription(team, { status: "past_due", productId: team.product.id });
      const session = await makeSession(team, {
        type: "subscription",
        customerId: old.externalCustomerId,
        replacesSubscriptionId: old.id,
      });
      await handleEvent(creationFor(session));
      expect((await reloadSubscription(old.id)).cancelRequestedAt).toBeInstanceOf(Date);
      const { subscriptionId } = await reloadSession(session.id);
      expect((await reloadSubscription(subscriptionId!)).replacesSubscriptionId).toBe(old.id);

      state.mails.length = 0;
      await handleEvent(event("SubscriptionCancelled", { subscriptionId: BigInt(old.onChainId!) }));
      expect((await reloadSubscription(old.id)).status).toBe("cancelled");
      expect(kinds()).toEqual([]);
      const cancelled = (await webhooksOf(team)).find((h) => h.event === "subscription.cancelled");
      expect(cancelled?.data.reason).toBe("replaced");
    });

    it("lets the old one be cancelled at once, unless a charge was sent for it", async () => {
      const lease = new Date(Date.now() + 600_000);
      for (const [lastChargeTxHash, left] of [
        [null, null],
        [hex(32), lease],
      ] as const) {
        const old = await makeSubscription(team, {
          status: "past_due",
          chargeLeaseUntil: lease,
          lastChargeTxHash,
        });
        const session = await makeSession(team, {
          type: "subscription",
          customerId: old.externalCustomerId,
          replacesSubscriptionId: old.id,
        });
        await handleEvent(creationFor(session));
        const after = await reloadSubscription(old.id);
        expect(after.cancelRequestedAt).toBeInstanceOf(Date);
        expect(after.chargeLeaseUntil).toEqual(left);
      }
    });

    it("never reaches into another team", async () => {
      const foreign = await makeSubscription(await makeTeam(), { status: "past_due" });
      const session = await makeSession(team, {
        type: "subscription",
        replacesSubscriptionId: foreign.id,
      });
      expect(await handleEvent(creationFor(session))).toEqual({ done: true });
      expect((await reloadSubscription(foreign.id)).cancelRequestedAt).toBeNull();
    });
  });

  describe("limits of coupons and links", () => {
    const makeCoupon = async (values = {}) =>
      (
        await db
          .insert(coupons)
          .values({
            organizationId: team.id,
            livemode: false,
            code: hex(4),
            type: "percent",
            percentOff: 90,
            duration: "once",
            maxRedemptions: 1,
            ...values,
          })
          .returning()
      )[0];
    const cheap = (appliedCouponId: string, values = {}) =>
      makeSession(team, {
        appliedCouponId,
        amount: 1_000_000n,
        subtotalAmount: 10_000_000n,
        discountAmount: 9_000_000n,
        discountCents: 900,
        ...values,
      });
    const uses = async (id: string) =>
      (await db.select().from(coupons).where(eq(coupons.id, id)))[0].redemptionCount;

    it.each(["one_time", "subscription"] as const)(
      "hold for who pays the contract directly (%s)",
      async (type) => {
        const coupon = await makeCoupon();
        const pay = async () => {
          const session = await cheap(coupon.id, { type });
          return handleEvent(
            type === "one_time"
              ? paymentFor(session)
              : creationFor(session, {
                  amount: 10_000_000n,
                  charge: { amount: 1_000_000n, fee: 0n, timestamp: at("2026-01-10T12:00:00Z"), logIndex: 2 },
                }),
          );
        };
        expect(await pay()).toEqual({ done: true });
        expect(await pay()).toMatchObject({ done: false, final: true, organizationId: team.id });
        expect(await uses(coupon.id)).toBe(1);
        expect(await paymentsOf(team.id)).toHaveLength(1);
      },
    );

    it.each([
      ["switched off", { isActive: false }],
      ["over", { redeemBy: new Date(0) }],
    ])("refuse a coupon that is %s", async (_name, values) => {
      const coupon = await makeCoupon(values);
      expect(await handleEvent(paymentFor(await cheap(coupon.id)))).toMatchObject({ final: true });
      expect(await uses(coupon.id)).toBe(0);
    });

    it("refuse a coupon for new customers to one who paid before", async () => {
      const wallet = hex(20);
      await handleEvent(paymentFor(await makeSession(team), { payer: wallet }));
      const coupon = await makeCoupon({ firstTimeCustomerOnly: true });
      const again = paymentFor(await cheap(coupon.id), { payer: wallet });
      expect(await handleEvent(again)).toMatchObject({ done: false, final: true });
      expect(await uses(coupon.id)).toBe(0);
    });

    it("let a payment through whose use was taken when it was sent", async () => {
      const coupon = await makeCoupon({ redemptionCount: 1, isActive: false });
      const session = await cheap(coupon.id, { status: "relaying" });
      await db.insert(couponRedemptions).values({
        couponId: coupon.id,
        organizationId: team.id,
        checkoutSessionId: session.id,
        discountCents: 900,
        livemode: false,
      });
      expect(await handleEvent(paymentFor(session))).toEqual({ done: true });
      expect(await uses(coupon.id)).toBe(1);
      const told = (await webhooksOf(team)).filter((hook) => hook.event === "coupon.redeemed");
      expect(told).toHaveLength(1);
    });

    it("keep the places of a link", async () => {
      const [link] = await db
        .insert(paymentLinks)
        .values({
          organizationId: team.id,
          livemode: false,
          productId: team.product.id,
          name: "L",
          maxRedemptions: 1,
        })
        .returning();
      const visit = (values = {}) => makeSession(team, { paymentLinkId: link.id, ...values });
      const sent = await visit({ status: "relaying" });
      expect(await handleEvent(paymentFor(await visit()))).toMatchObject({ final: true });
      expect(await handleEvent(paymentFor(sent))).toEqual({ done: true });
    });
  });

  it("records the second order of a transaction that was mined again", async () => {
    const [a, b] = [await makeSession(team), await makeSession(team)];
    const txHash = hex(32);
    await handleEvent(paymentFor(a, {}, { txHash, blockNumber: 50n, logIndex: 1 }));
    // On the first order's old position it is refused aloud, so it is kept.
    const clash = paymentFor(b, {}, { txHash, blockNumber: 51n, logIndex: 1 });
    await expect(handleEvent(clash)).rejects.toThrow();
    await handleEvent(paymentFor(b, {}, { txHash, blockNumber: 51n, logIndex: 4 }));
    await handleEvent(paymentFor(a, {}, { txHash, blockNumber: 51n, logIndex: 2 }));
    expect(await paymentsOf(team.id)).toHaveLength(2);
  });

  it("records one payment for a creation kept without its charge", async () => {
    const session = await makeSession(team, { type: "subscription" });
    const created = creationFor(session) as ChainEvent<"SubscriptionCreated">;
    const { charge, ...args } = created.args;
    state.chain = {
      status: "active",
      nextChargeDate: new Date((Number(charge!.timestamp) + MONTH) * 1000),
      interval: BigInt(MONTH),
      amount: 10_000_000n,
    };
    await handleEvent({ ...created, args });
    await handleEvent(
      event(
        "SubscriptionPaymentReceived",
        { ...args, fee: 50_000n, timestamp: charge!.timestamp },
        { txHash: created.txHash, blockNumber: created.blockNumber, logIndex: 1 },
      ),
    );
    expect(await paymentsOf(team.id)).toMatchObject([{ fee: 5 }]);
  });
});
