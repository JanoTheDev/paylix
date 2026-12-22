import { Paylix, PaylixError } from "@paylix/sdk";
import { type PaylixEvent, WebhookVerificationError, webhooks } from "@paylix/sdk/webhooks";
import express from "express";
import { currentUser, events, orders } from "./your-app";

const app = express();
const paylix = new Paylix({
  apiKey: process.env.PAYLIX_SECRET_KEY!,
  backendUrl: process.env.PAYLIX_URL!,
});

// Before express.json(): the signature covers the raw body.
app.post("/webhooks/paylix", express.raw({ type: "application/json" }), async (req, res) => {
  let event: PaylixEvent;
  try {
    event = webhooks.parse({
      payload: req.body,
      signature: req.headers["x-paylix-signature"],
      secret: process.env.PAYLIX_WEBHOOK_SECRET,
    });
  } catch (err) {
    if (!(err instanceof WebhookVerificationError)) throw err;
    return res.status(400).send("Invalid signature");
  }
  // "Send test" signs example data with the live secret too: only a test server may use it.
  if (!event.livemode && process.env.ACCEPT_TEST_EVENTS !== "true") return res.send("ok");
  if (event.event === "payment.confirmed" && !(await events.isHandled(event.id))) {
    await orders.markPaid(event.data.metadata.orderId, event.data.paymentId);
    await events.markHandled(event.id);
  }
  res.send("ok");
});

app.use(express.json());

app.post("/checkout", async (_req, res) => {
  const user = await currentUser(); // from your session, never from the request
  if (!user) return res.status(401).json({ error: "Sign in first" });
  const order = await orders.create({ userId: user.id });
  try {
    const { checkoutUrl, checkoutId } = await paylix.createCheckout({
      productId: process.env.PAYLIX_PRODUCT_ID!,
      customerId: user.id,
      successUrl: `${process.env.APP_URL}/thanks`,
      cancelUrl: `${process.env.APP_URL}/pricing`,
      metadata: { orderId: order.id },
    });
    await orders.saveCheckout(order.id, checkoutId);
    res.redirect(303, checkoutUrl);
  } catch (err) {
    if (!(err instanceof PaylixError)) throw err;
    console.error("Checkout failed:", err.code);
    res.status(502).json({ error: "Paying is not possible right now" });
  }
});

app.listen(3000);
