/** A merchant's webhook endpoint that a test can make slow or broken. */
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { waitFor } from "./contracts";

export type Received = {
  id?: string;
  event: string;
  livemode: boolean;
  data: Record<string, unknown>;
  /** Is the signature right for the secret? */
  signed: boolean;
  /** The status this endpoint answered with; 0 when it never did. */
  answered: number;
  at: number;
};

export async function startReceiver(secret: string) {
  const all: Received[] = [];
  const receiver = {
    url: "",
    /** Every request, retries included, oldest first. */
    all,
    /** The answer to the next requests: a status, "hang", or a redirect target. */
    answer: 200 as number | "hang" | { redirect: string },
    /** Events that were accepted. */
    events: (event?: string) => all.filter((r) => r.answered === 200 && (!event || r.event === event)),
    waitFor: (event: string, count = 1, timeoutMs = 20_000) =>
      waitFor(() => `${count} × ${event} (got: ${all.map((r) => `${r.event} ${r.answered}`).join(", ") || "nothing"})`, async () => {
        const found = receiver.events(event);
        return found.length >= count && found;
      }, timeoutMs),
    close: () => new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    }),
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    const parts = String(req.headers["x-paylix-signature"] ?? "").split(",").map((p) => p.split("="));
    const t = parts.find(([k]) => k === "t")?.[1];
    const mac = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    const { answer } = receiver;
    all.push({
      ...JSON.parse(body),
      signed: parts.some(([k, v]) => k === "v1" && v === mac),
      answered: typeof answer === "number" ? answer : answer === "hang" ? 0 : 302,
      at: Date.now(),
    });
    if (answer === "hang") return;
    if (typeof answer === "number") res.writeHead(answer).end();
    else res.writeHead(302, { location: answer.redirect }).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  receiver.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  return receiver;
}
export type Receiver = Awaited<ReturnType<typeof startReceiver>>;
