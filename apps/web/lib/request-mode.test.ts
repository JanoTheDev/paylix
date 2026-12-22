import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ cookie: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (state.cookie ? { value: state.cookie } : undefined) }),
}));

beforeEach(() => {
  vi.resetModules();
  state.cookie = undefined;
});

describe("getDashboardMode", () => {
  it.each([
    ["base", "live"],
    ["base-sepolia", "test"],
  ])("is the mode of the server's network on %s, whatever the cookie says", async (network, mode) => {
    vi.stubEnv("NEXT_PUBLIC_NETWORK", network);
    const { getDashboardMode, getDashboardLivemode } = await import("./request-mode");
    for (const cookie of [undefined, "live", "test", "production"]) {
      state.cookie = cookie;
      expect(await getDashboardMode()).toBe(mode);
      expect(await getDashboardLivemode()).toBe(mode === "live");
    }
  });
});

describe("parseModeCookie", () => {
  it("knows only 'live'; anything else is test", async () => {
    vi.stubEnv("NEXT_PUBLIC_NETWORK", "base");
    const { parseModeCookie } = await import("./request-mode");
    expect(parseModeCookie("live")).toBe("live");
    for (const value of ["test", undefined, "production", "", "TEST"]) {
      expect(parseModeCookie(value)).toBe("test");
    }
  });
});
