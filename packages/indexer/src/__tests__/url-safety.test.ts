import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardedLookup, isBlockedIp, validateWebhookUrl } from "@paylix/db/url-safety";
import { postWebhook } from "../post-webhook";

const answers = vi.hoisted(() => ({ next: [] as Array<{ address: string; family: number }[]> }));
vi.mock("node:dns", () => ({
  lookup: (_host: string, _options: object, done: (e: Error | null, a?: unknown) => void) => {
    const found = answers.next.shift();
    if (found) done(null, found);
    else done(new Error("ENOTFOUND"));
  },
}));

const v4 = (address: string) => ({ address, family: 4 });

afterEach(() => {
  vi.unstubAllEnvs();
  answers.next = [];
});

describe("addresses the server must never call", () => {
  it.each([
    "127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "192.0.0.8", "224.0.0.1", "255.255.255.255", "::", "::1",
    "fe80::1", "fe80::1%eth0", "fd00:ec2::254", "ff02::1", "::ffff:10.0.0.5", "::ffff:a00:5",
    "::ffff:a9fe:a9fe", "::10.0.0.5", "2002:a00:5::", "64:ff9b::a00:5", "2001::1", "2001:db8::1",
    "", "nonsense",
  ])("%s", (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e"])(
    "%s is public",
    (ip) => expect(isBlockedIp(ip)).toBe(false),
  );
});

describe("validateWebhookUrl", () => {
  it.each([
    "https://[::ffff:10.0.0.5]/x", "https://[::ffff:169.254.169.254]/", "https://[2002:a00:5::]/",
    "https://[::1]/", "https://127.1/", "https://2130706433/", "https://0x7f.1/", "https://169.254.169.254/",
    "http://8.8.8.8/", "https://user:pw@8.8.8.8/", "ftp://8.8.8.8/", "file:///etc/passwd", "nope",
  ])("refuses %s, whatever NODE_ENV says", async (url) => {
    for (const env of ["production", "development", ""]) {
      vi.stubEnv("NODE_ENV", env);
      expect(await validateWebhookUrl(url)).toEqual(expect.any(String));
    }
  });

  it("refuses a name when any of its addresses is private", async () => {
    answers.next = [[v4("8.8.8.8"), v4("10.0.0.5")]];
    expect(await validateWebhookUrl("https://mixed.example/")).toMatch(/Private/);
  });

  it("accepts a public name", async () => {
    answers.next = [[v4("8.8.8.8")]];
    expect(await validateWebhookUrl("https://shop.example/hook")).toBeNull();
  });

  it("allows local addresses only when told to", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
    expect(await validateWebhookUrl("http://127.0.0.1:4000/hook")).toBeNull();
  });
});

describe("postWebhook", () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  async function listen(handler: Parameters<typeof createServer>[1]) {
    server = createServer(handler);
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  }

  it("checks the address the socket connects to, not an earlier answer", async () => {
    let hits = 0;
    const port = await listen((_req, res) => {
      hits++;
      res.end();
    });
    // Public when it was registered, ours when it is called.
    answers.next = [[v4("8.8.8.8")], [v4("127.0.0.1")]];
    const url = `https://rebind.example:${port}/`;
    expect(await validateWebhookUrl(url)).toBeNull();
    await expect(postWebhook(url, "{}", "sig")).rejects.toThrow(/Private/);
    expect(hits).toBe(0);
  });

  it("does not follow a redirect", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
    const paths: string[] = [];
    const port = await listen((req, res) => {
      paths.push(req.url ?? "");
      res.writeHead(307, { location: "/inside" }).end();
    });
    const response = await postWebhook(`http://127.0.0.1:${port}/hook`, "{}", "sig");
    expect(response.status).toBe(307);
    expect(paths).toEqual(["/hook"]);
  });

  it("gives up on an endpoint that never answers", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
    const port = await listen(() => {});
    await expect(postWebhook(`http://127.0.0.1:${port}/`, "{}", "sig", 200)).rejects.toThrow("timeout");
  });

  it("does not wait for a body that never ends, and keeps little of it", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
    const port = await listen((req, res) => {
      res.writeHead(200);
      res.write(req.url === "/big" ? "x".repeat(100_000) : "a\0b");
    });
    const slow = await postWebhook(`http://127.0.0.1:${port}/slow`, "{}", "sig", 300);
    expect(slow).toEqual({ status: 200, body: "ab" });
    const big = await postWebhook(`http://127.0.0.1:${port}/big`, "{}", "sig", 5_000);
    expect(big.body).toHaveLength(1_000);
  });

  it("answers a lookup in both forms node asks for", async () => {
    answers.next = [[v4("8.8.8.8")], [v4("8.8.8.8")]];
    const one = await new Promise((r) => guardedLookup("a", {}, (...a) => r(a)));
    const all = await new Promise((r) => guardedLookup("a", { all: true }, (...a) => r(a)));
    expect(one).toEqual([null, "8.8.8.8", 4]);
    expect(all).toEqual([null, [v4("8.8.8.8")]]);
  });
});
