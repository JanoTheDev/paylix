/** The quickstart of the docs, with the code it prints. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";

const saved: { order?: string; checkout?: string; paid?: string } = {};
vi.mock("../../../apps/docs/samples/your-app", () => ({
  currentUser: async () => ({ id: "user_123" }),
  orders: {
    create: async () => ({ id: "order_42" }),
    saveCheckout: async (_order: string, checkout: string) => { saved.checkout = checkout; },
    latestFor: async () => (saved.checkout ? { id: "order_42", checkoutId: saved.checkout } : null),
    markPaid: async (order: string | undefined, payment: string) => { saved.order = order; saved.paid = payment; },
  },
  access: { grant: async () => {}, end: async () => {} },
  events: { isHandled: async () => false, markHandled: async () => {} },
}));

let lab: Lab;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "quickstart", network: "base-sepolia" });
  shop = await createMerchant(lab, { livemode: false });
  // The first run builds the web app for the test network.
}, 600_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await shop?.receiver.close();
  await lab?.stop();
});

test("the quickstart leads to a paid order", async () => {
  const buyer = await createBuyer(lab, {}, lab.test.networkKey);
  vi.stubEnv("PAYLIX_URL", lab.url);
  vi.stubEnv("PAYLIX_SECRET_KEY", shop.apiKey);
  vi.stubEnv("PAYLIX_WEBHOOK_SECRET", shop.secret);
  vi.stubEnv("APP_URL", "http://localhost:3000");
  vi.stubEnv("ACCEPT_TEST_EVENTS", "true");
  vi.stubEnv("TEST_WALLET", buyer.address);

  // Step 4: a product and test money.
  const print = vi.spyOn(console, "log").mockImplementation(() => {});
  await import("../../../apps/docs/samples/quickstart/setup");
  // The file does not export its promise: readers run it with tsx, as a plain script.
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(2), { timeout: 60_000, interval: 250 });
  const productId = print.mock.calls[0][1] as string;
  print.mockRestore();
  vi.stubEnv("PAYLIX_PRODUCT_ID", productId);
  await vi.waitFor(async () => expect(await buyer.balance("USDC")).toBe(1_000_000_000n), {
    timeout: 60_000,
    interval: 500,
  });

  // Step 7 comes before paying here: the endpoint has to hear about it.
  const { POST: receive } = await import("../../../apps/docs/samples/quickstart/app/api/webhooks/paylix/route");
  const answers: number[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const headers = { "x-paylix-signature": String(req.headers["x-paylix-signature"]) };
    const { status } = await receive(new Request("http://shop", { method: "POST", headers, body: Buffer.concat(chunks) }));
    answers.push(status);
    res.writeHead(status).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  await shop.addWebhook(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/webhooks/paylix`);

  try {
    // Step 5: the shop's server makes the checkout and sends the buyer there.
    const { POST: buy } = await import("../../../apps/docs/samples/quickstart/app/api/checkout/route");
    const { isPaid } = await import("../../../apps/docs/samples/quickstart/lib/is-paid");
    const answer = await buy();
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toContain(`/checkout/${saved.checkout}?key=`);
    const checkout = saved.checkout as string;
    expect(await isPaid("user_123")).toBe(false);

    // Step 6: the buyer pays.
    await buyer.open(checkout);
    if ((await shop.session(checkout)).status === "awaiting_currency") await buyer.pick(checkout, "USDC");
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    expect(await isPaid("user_123")).toBe(true);

    // Step 7: the shop's server knows, by its own order id.
    await waitFor("the order to be marked as paid", async () => saved.paid);
    expect(saved.order).toBe("order_42");
    expect(answers.every((status) => status === 200)).toBe(true);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
