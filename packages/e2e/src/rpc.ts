/** The door between Paylix and a lab chain. Tests close it to act out a bad RPC. */
import http from "node:http";
import type { AddressInfo } from "node:net";

export type RpcCall = { method: string; params: unknown[] };
/**
 * `ok`     passes everything on
 * `down`   refuses the connection
 * `hang`   never answers
 * `limit`  answers 429
 * `lost`   passes transactions on but drops the answer, as a timeout after sending does
 */
export type RpcMode = "ok" | "down" | "hang" | "limit" | "lost";

export type RpcProxy = {
  url: string;
  mode: RpcMode;
  /** Every call since the start, oldest first. */
  calls: RpcCall[];
  /** Called before a request is passed on; may wait, or throw to fail it. */
  before: ((calls: RpcCall[]) => void | Promise<void>) | null;
  close: () => Promise<void>;
};

export async function startRpcProxy(target: string): Promise<RpcProxy> {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const calls = [JSON.parse(body.toString())].flat() as RpcCall[];
      proxy.calls.push(...calls);
      if (proxy.mode === "down") return void req.socket.destroy();
      if (proxy.mode === "hang") return;
      if (proxy.mode === "limit") return void res.writeHead(429).end("rate limited");
      await proxy.before?.(calls);
      const answer = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      const text = await answer.text();
      if (proxy.mode === "lost" && calls.some((c) => c.method === "eth_sendRawTransaction")) {
        return void req.socket.destroy();
      }
      res.writeHead(answer.status, { "content-type": "application/json" }).end(text);
    } catch {
      req.socket.destroy();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const proxy: RpcProxy = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    mode: "ok",
    calls: [],
    before: null,
    close: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
  return proxy;
}
