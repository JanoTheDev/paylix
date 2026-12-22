import { type PaylixEvent, WebhookVerificationError, webhooks } from "@paylix/sdk/webhooks";
import type { NextApiRequest, NextApiResponse } from "next";
import { events, orders } from "../../../lib/your-app";

// The signature covers the raw body, so Next.js must not parse it.
export const config = { api: { bodyParser: false } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);

  let event: PaylixEvent;
  try {
    event = webhooks.parse({
      payload: Buffer.concat(chunks),
      signature: req.headers["x-paylix-signature"] as string | undefined,
      secret: process.env.PAYLIX_WEBHOOK_SECRET,
    });
  } catch (err) {
    if (!(err instanceof WebhookVerificationError)) throw err;
    return res.status(400).end("Invalid signature");
  }

  // "Send test" signs example data with the live secret too: only a test server may use it.
  if (!event.livemode && process.env.ACCEPT_TEST_EVENTS !== "true") return res.status(200).end("ok");
  if (event.event === "payment.confirmed" && !(await events.isHandled(event.id))) {
    await orders.markPaid(event.data.metadata.orderId, event.data.paymentId);
    await events.markHandled(event.id);
  }
  return res.status(200).end("ok");
}
