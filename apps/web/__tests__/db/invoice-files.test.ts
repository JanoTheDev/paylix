import { randomUUID } from "node:crypto";
import { invoices } from "@paylix/db/schema";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TEST_DB, db, makeCustomer, makePayment, makeProduct, makeTeam } from "./setup";
import { GET as PDF } from "@/app/i/[token]/pdf/route";
import { GET as RECEIPT } from "@/app/i/[token]/receipt/route";

describe.skipIf(!TEST_DB)("the files of an invoice", () => {
  const hostedToken = randomUUID();
  beforeAll(async () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    const team = await makeTeam();
    const customer = await makeCustomer(team);
    const payment = await makePayment(team, (await makeProduct(team)).id, customer.id);
    await db.insert(invoices).values({
      organizationId: team.id, paymentId: payment.id, customerId: customer.id, hostedToken,
      number: '\u2116";x=1/7', merchantLegalName: "Shop", subtotalCents: 1000, totalCents: 1000, livemode: false,
    });
  });
  const get = (file: typeof PDF, ip: string) =>
    file(new Request("http://test/i", { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ token: hostedToken }) });

  it("open whatever the merchant put into the number", async () => {
    for (const [file, name] of [[PDF, "-x-1-7.pdf"], [RECEIPT, "receipt--x-1-7.pdf"]] as const) {
      const res = await get(file, "203.0.113.1");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toBe(`inline; filename="${name}"`);
    }
  });

  it("cannot be made without end by one visitor", async () => {
    const statuses = [];
    for (let i = 0; i < 31; i++) statuses.push((await get(i % 2 ? PDF : RECEIPT, "203.0.113.2")).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  }, 60_000);
});
