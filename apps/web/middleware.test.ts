import { readdirSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { config, middleware } from "./middleware";

const COOKIE = "better-auth.session_token=x";
const send = (path: string, headers: Record<string, string> = {}, method = "POST") =>
  middleware(new NextRequest(`https://app.test${path}`, { method, headers }));
const evil = { cookie: COOKIE, origin: "https://evil.test" };

describe("requests from another site", () => {
  it.each(["/api/keys", "/api/checkout-links", "/api/checkout-links/1", "/api/settings"])(
    "are refused on %s",
    async (path) => {
      const res = await send(path, evil);
      expect(res.status).toBe(403);
      expect(res.headers.get("x-request-id")).toBeTruthy();
    },
  );

  it("are refused when they carry an Authorization header that is no API key", async () => {
    expect((await send("/api/keys", { ...evil, authorization: "Basic eDp5" })).status).toBe(403);
  });

  it.each(["/api/checkout", "/api/checkout/1/relay", "/api/portal/1"])(
    "may call the buyer's route %s",
    async (path) => {
      expect((await send(path, evil)).status).toBe(200);
    },
  );

  it("may use an API key, which no page can take from a visitor", async () => {
    expect((await send("/api/keys", { ...evil, authorization: "Bearer sk_test_x" })).status).toBe(200);
  });
});

it("lets the dashboard itself through", async () => {
  const res = await send("/api/keys", { cookie: COOKIE, origin: "https://app.test" });
  expect(res.status).toBe(200);
});

it("gives every API answer an id of its own, and never the caller's", async () => {
  const ids = await Promise.all(
    [1, 2].map(async () => {
      const res = await send("/api/keys", { "x-request-id": "mine" }, "GET");
      return res.headers.get("x-request-id");
    }),
  );
  expect(new Set(ids).size).toBe(2);
  expect(ids).not.toContain("mine");
});

it("guards every dashboard page", async () => {
  const pages = readdirSync("app/(dashboard)", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `/${entry.name}/:path*`);
  expect(config.matcher).toEqual(expect.arrayContaining(pages));
  vi.stubEnv("BETTER_AUTH_URL", "https://public.test");
  const res = await send("/user/settings", {}, "GET");
  expect(res.headers.get("location")).toBe("https://public.test/login");
  vi.unstubAllEnvs();
});
