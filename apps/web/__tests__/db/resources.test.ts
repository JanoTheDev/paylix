// First: it sets the database address before anything opens a connection.
import {
  call,
  db,
  hex,
  makeCustomer,
  makeMember,
  makePayment,
  makeProduct,
  makeTeam,
  signIn,
  TEST_DB,
  type Team,
} from "./setup";
import { customers, invoices, products, webhookDeliveries, webhooks } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as unblock } from "@/app/api/blocklist/[id]/route";
import { GET as blocklist, POST as block } from "@/app/api/blocklist/route";
import { POST as resend } from "@/app/api/invoices/[id]/resend/route";
import { GET as detail } from "@/app/api/payments/[id]/detail/route";
import { PATCH as patchPayment } from "@/app/api/payments/[id]/route";
import { DELETE as archive } from "@/app/api/products/[id]/route";
import { __clearAllBuckets } from "@/lib/rate-limit";

const sendMail = vi.hoisted(() => vi.fn());
vi.mock("@paylix/mailer", () => ({ sendMail }));

describe.skipIf(!TEST_DB)("blocklist, invoices and payment details", () => {
  let team: Team;
  let payment: Awaited<ReturnType<typeof makePayment>>;
  let customer: Awaited<ReturnType<typeof makeCustomer>>;

  beforeEach(async () => {
    __clearAllBuckets();
    sendMail.mockReset().mockResolvedValue({ ok: true });
    team = await makeTeam();
    customer = await makeCustomer(team);
    payment = await makePayment(team, (await makeProduct(team)).id, customer.id);
    signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
  });

  const invoice = async () =>
    (
      await db
        .insert(invoices)
        .values({
          organizationId: team.id,
          livemode: false,
          paymentId: payment.id,
          customerId: customer.id,
          hostedToken: hex(16),
          number: "INV-1",
          subtotalCents: 100,
          totalCents: 100,
          customerEmail: "buyer@example.com",
          merchantSupportEmail: "ceo@bigbank.example",
          merchantLegalName: "Shop",
        })
        .returning()
    )[0];

  it("blocks and unblocks by key, once per value and mode", async () => {
    signIn(null);
    const add = (value: string, type = "wallet") =>
      call(block, { key: team.key, body: { type, value } });
    const wallet = hex(20);
    const first = await add(wallet.toUpperCase().replace("0X", "0x"));
    expect(first.status).toBe(201);
    const entry = await first.json();
    expect(entry).toMatchObject({ value: wallet, livemode: false, createdBy: null });
    expect((await add(wallet)).status).toBe(409);
    expect((await add("0x12")).status).toBe(400);
    expect((await add("NLD", "country")).status).toBe(400);

    const other = await makeTeam();
    const remove = (key: string) =>
      call(unblock, { key, method: "DELETE", params: { id: entry.id } });
    expect((await remove(other.key)).status).toBe(404);
    expect((await remove(team.key)).status).toBe(200);
    expect(await (await call(blocklist, { key: team.key })).json()).toEqual([]);
  });

  it("lets members read the blocklist but not change it", async () => {
    signIn({ userId: await makeMember(team.id, "member"), organizationId: team.id });
    expect((await call(blocklist)).status).toBe(200);
    expect((await call(block, { body: { type: "country", value: "NL" } })).status).toBe(403);
  });

  it("sends an invoice again from the operator's address, a few times an hour", async () => {
    const { id, hostedToken } = await invoice();
    const send = () => call(resend, { method: "POST", params: { id } });
    expect(await (await send()).json()).toEqual({ ok: true });
    const mail = sendMail.mock.calls[0][0];
    expect(mail).toMatchObject({ to: "buyer@example.com", replyTo: "ceo@bigbank.example" });
    expect(mail.from).not.toContain("bigbank");
    expect(mail.react.props.hostedUrl).toContain(`/i/${hostedToken}`);
    await send();
    await send();
    const fourth = await send();
    expect(fourth.status).toBe(429);
    expect(fourth.headers.get("retry-after")).toBeTruthy();
    expect(sendMail).toHaveBeenCalledTimes(3);
  });

  it("does not repeat what the mail server said", async () => {
    const { id } = await invoice();
    sendMail.mockResolvedValue({ ok: false, error: "connect ECONNREFUSED mail.internal:25" });
    const text = await (await call(resend, { method: "POST", params: { id } })).text();
    expect(text).toContain('"ok":false');
    expect(text).not.toContain("mail.internal");
  });

  it("sends no invoice to a deleted customer, or for another team", async () => {
    const { id } = await invoice();
    await db.update(customers).set({ deletedAt: new Date() }).where(eq(customers.id, customer.id));
    expect((await call(resend, { method: "POST", params: { id } })).status).toBe(400);
    const other = await makeTeam();
    signIn({ userId: await makeMember(other.id, "owner"), organizationId: other.id });
    expect((await call(resend, { method: "POST", params: { id } })).status).toBe(404);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("shows only the deliveries about this payment", async () => {
    const [hook] = await db
      .insert(webhooks)
      .values({
        organizationId: team.id,
        livemode: false,
        url: "https://example.com/h",
        secret: "s",
        events: ["payment.confirmed"],
      })
      .returning();
    const about = (paymentId: string) => ({
      webhookId: hook.id,
      livemode: false,
      event: "payment.confirmed",
      payload: { data: { paymentId } },
    });
    const [mine] = await db
      .insert(webhookDeliveries)
      .values([about(payment.id), about(customer.id)])
      .returning({ id: webhookDeliveries.id });
    const response = await call(detail, { params: { id: payment.id } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(JSON.stringify(body)).toContain(mine.id);
    expect(body.webhookDeliveries).toHaveLength(1);
    expect((await call(detail, { params: { id: "abc" } })).status).toBe(404);
  });

  it("changes a payment's metadata, for its own team", async () => {
    const patch = (body: unknown, id = payment.id) =>
      call(patchPayment, { method: "PATCH", params: { id }, body });
    const response = await patch({ metadata: { note: "x" } });
    expect((await response.json()).payment.metadata).toEqual({ note: "x" });
    expect((await patch({ metadata: { note: 5 } })).status).toBe(400);
    expect((await patch({ metadata: {} }, "abc")).status).toBe(404);
  });

  it("archives a product, for its own team", async () => {
    const theirs = await makeProduct(await makeTeam());
    const remove = (id: string) => call(archive, { method: "DELETE", params: { id } });
    expect((await remove(payment.productId as string)).status).toBe(200);
    const [row] = await db.select().from(products).where(eq(products.id, payment.productId as string));
    expect(row.isActive).toBe(false);
    expect((await remove(theirs.id)).status).toBe(404);
  });
});
