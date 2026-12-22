import { webhooks } from "@paylix/sdk/webhooks";
import { POST } from "../app/api/webhooks/paylix/route";

const secret = process.env.PAYLIX_WEBHOOK_SECRET!;

export async function deliver(event: { id: string; event: string; data: unknown }) {
  const payload = JSON.stringify({
    livemode: false,
    timestamp: new Date().toISOString(),
    ...event,
  });
  return POST(
    new Request("http://localhost/webhooks/paylix", {
      method: "POST",
      headers: { "x-paylix-signature": webhooks.sign({ payload, secret }) },
      body: payload,
    }),
  );
}
