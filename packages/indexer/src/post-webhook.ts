import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { checkWebhookUrl, guardedLookup } from "@paylix/db/url-safety";

const TIMEOUT_MS = 10_000;
const RESPONSE_LIMIT = 1_000;

/**
 * One POST. Redirects are not followed, the socket only connects to an address
 * that passed the check, and at most RESPONSE_LIMIT characters are read back.
 */
export function postWebhook(
  url: string,
  body: string,
  signature: string,
  timeoutMs = TIMEOUT_MS,
): Promise<{ status: number; body: string }> {
  const refused = checkWebhookUrl(url);
  if (refused) return Promise.reject(new Error(refused));

  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    // Set once the status is known; from then on nothing can fail any more.
    let finish: (() => void) | null = null;

    const req = send(
      target,
      {
        method: "POST",
        agent: false,
        lookup: guardedLookup,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "User-Agent": "Paylix-Webhook/1.0",
          "x-paylix-signature": signature,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        finish = () => {
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString("utf8").slice(0, RESPONSE_LIMIT);
          // Postgres text cannot hold a NUL.
          resolve({ status: res.statusCode ?? 0, body: text.replaceAll("\0", "") });
          req.destroy();
        };
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= RESPONSE_LIMIT * 4) finish?.();
        });
        res.on("error", finish);
        res.on("close", finish);
      },
    );
    const timer = setTimeout(() => {
      if (finish) finish();
      else req.destroy(new Error("timeout"));
    }, timeoutMs);
    req.on("error", (err) => {
      clearTimeout(timer);
      if (finish) finish();
      else reject(err);
    });
    req.end(body);
  });
}
