import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A database that fails at once: the limiter answers before it is asked, so only
// the 429 matters here. Its counters outlive a test: use new addresses.
vi.mock("@/lib/db", async () => ({
  db: (await import("drizzle-orm/postgres-js")).drizzle.mock(),
}));
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("BETTER_AUTH_SECRET", "only-for-this-test-0123456789abcdefghij");
  vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
  vi.stubEnv("NEXT_PUBLIC_NETWORK", "base-sepolia");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function signIns(headers: Record<string, string>[]): Promise<boolean[]> {
  const { POST } = await import("@/app/api/auth/[...all]/route");
  const limited: boolean[] = [];
  for (const [n, h] of headers.entries()) {
    const res = await POST(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000", ...h },
        // Another account each time: attempts on one account have a limit of their own.
        body: JSON.stringify({ email: `a${n}@example.com`, password: "wrong-password" }),
      }),
    );
    limited.push(res.status === 429);
  }
  return limited;
}
const five = <T>(f: (n: number) => T) => [1, 2, 3, 4, 5].map(f);

describe("sign-in limit", () => {
  it("counts each client on its own behind two proxies", async () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "2");
    const r = await signIns(five((n) => ({ "x-forwarded-for": `203.0.113.${n}, 10.0.0.1` })));
    expect(r).toEqual([false, false, false, false, false]);
  });

  it("holds when the client adds a forged address in front", async () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    const r = await signIns(five((n) => ({ "x-forwarded-for": `198.51.100.${n}, 203.0.113.9` })));
    expect(r).toEqual([false, false, false, true, true]);
  });

  it("holds when the client forges the internal header", async () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    const forged = (n: number) => ({ "x-paylix-client-ip": `198.51.100.${n}` });
    expect(
      await signIns(five((n) => ({ ...forged(n), "x-forwarded-for": "203.0.113.77" }))),
    ).toEqual([false, false, false, true, true]);
  });

  it("shares one roomier limit when no proxy names the client, whatever the client claims", async () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
    const forged = Array.from({ length: 32 }, (_, n) => ({
      "x-paylix-client-ip": `198.51.100.${n}`,
      "x-forwarded-for": `198.51.100.${n}`,
    }));
    const limited = await signIns(forged);
    // One stranger must not lock everybody out with three wrong attempts.
    expect(limited.slice(0, 30)).not.toContain(true);
    expect(limited.slice(30)).toEqual([true, true]);
  });
});
