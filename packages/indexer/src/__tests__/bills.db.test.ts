/** What a payment for a bill leaves behind. */
import { checkoutSessions, customers, invoiceLineItems, invoices, paymentRequests } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, HAS_DB, hex, makeSession, makeTeam, paymentFor, type Team, webhooksOf } from "./setup-db";
import { runCheckoutRecoveryTick } from "../abandonment";
import { handleEvent } from "../handlers";

vi.mock("../listener", () => ({ isChainCaughtUp: () => true }));

describe.skipIf(!HAS_DB)("a payment for a bill", () => {
  let team: Team;
  beforeEach(async () => {
    team = await makeTeam();
  });

  const makeBill = async (values: Partial<typeof paymentRequests.$inferInsert> = {}) =>
    (
      await db
        .insert(paymentRequests)
        .values({
          organizationId: team.id,
          livemode: false,
          tokenHash: hex(32),
          recipientName: "Ada Lovelace",
          recipientEmail: "ada@example.com",
          lines: [
            { description: "Design work", quantity: 2, unitAmount: "4000000" },
            { description: "Hosting", quantity: 1, unitAmount: "2000000" },
          ],
          subtotalAmount: 10_000_000n,
          amount: 10_000_000n,
          networkKey: "base-sepolia",
          tokenSymbol: "USDC",
          ...values,
        })
        .returning()
    )[0];
  const invoicesOf = () =>
    db.select().from(invoices).where(eq(invoices.organizationId, team.id)).orderBy(invoices.number);

  it("makes an invoice for whom the bill names, also from a wallet that paid before", async () => {
    const wallet = hex(20);
    await handleEvent(paymentFor(await makeSession(team, { customerId: null }), { payer: wallet }));
    const bill = await makeBill();
    const session = await makeSession(team, { customerId: null, paymentRequestId: bill.id });
    await handleEvent(paymentFor(session, { payer: wallet }));
    const [, invoice] = await invoicesOf();
    expect(invoice).toMatchObject({ customerEmail: "ada@example.com", customerName: "Ada Lovelace" });
    const lines = await db.select().from(invoiceLineItems).where(eq(invoiceLineItems.invoiceId, invoice.id));
    expect(lines.map((l) => [l.description, l.amountCents]).sort()).toEqual([["Design work", 800], ["Hosting", 200]]);
    // The customer of that wallet stays as it was.
    const [customer] = await db.select().from(customers).where(eq(customers.organizationId, team.id));
    expect(customer.email).toBeNull();
  });

  it("changes nothing about the customer it names, whoever pays", async () => {
    const [named] = await db
      .insert(customers)
      .values({ organizationId: team.id, livemode: false, customerId: "c8", lastName: "Lovelace" })
      .returning();
    const bill = await makeBill({ customerId: named.id, recipientName: "Lovelace" });
    const session = await makeSession(team, {
      customerId: "c8",
      paymentRequestId: bill.id,
      buyerFirstName: "Lovelace",
      buyerEmail: "ada@example.com",
      buyerCountry: "DE",
    });
    await handleEvent(paymentFor(session));
    const [after] = await db.select().from(customers).where(eq(customers.id, named.id));
    expect(after).toEqual(named);
    expect((await invoicesOf())[0]).toMatchObject({ customerName: "Lovelace", customerCountry: "DE" });
  });

  it("closes the other checkouts of the bill without news for the shop", async () => {
    const paid = await makeBill();
    const withdrawn = await makeBill({ status: "void" });
    await handleEvent(paymentFor(await makeSession(team, { paymentRequestId: paid.id })));
    const over = { expiresAt: new Date(Date.now() - 3_600_000) };
    const left = await makeSession(team, { paymentRequestId: paid.id, ...over });
    const other = await makeSession(team, { paymentRequestId: withdrawn.id, ...over });
    await runCheckoutRecoveryTick();
    for (const { id } of [left, other]) {
      const [row] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id));
      expect(row.status).toBe("expired");
    }
    const told = (await webhooksOf(team)).filter((hook) => hook.event === "checkout.expired");
    expect(told).toHaveLength(1);
    expect(JSON.stringify(told[0])).toContain(other.id);
  });
});
