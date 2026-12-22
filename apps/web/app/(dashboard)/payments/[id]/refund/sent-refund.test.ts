import { afterEach, describe, expect, it, vi } from "vitest";
import { readCents, readSentRefund, saveSentRefund } from "./sent-refund";

afterEach(() => vi.unstubAllGlobals());

describe("readCents", () => {
  it.each([
    ["12.5", 1250],
    ["0,01", 1],
    [" 20 ", 2000],
    ["20.01", null],
    ["0", null],
    ["-1", null],
    ["1e1", null],
    ["1.234", null],
    ["", null],
  ])("reads %j as %j", (input, cents) => expect(readCents(input, 2000)).toBe(cents));
});

describe("a refund that was sent and not recorded", () => {
  it("is found again until it is recorded", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    });
    const refund = { cents: 500, reason: "", txHash: "0x1", at: "2026-01-01T00:00:00Z" };
    expect(saveSentRefund("a", refund)).toBe(true);
    expect(readSentRefund("a")).toEqual(refund);
    expect(readSentRefund("b")).toBeNull();
    saveSentRefund("a", null);
    expect(readSentRefund("a")).toBeNull();
    kept.set("paylix:refund:a", "{broken");
    expect(readSentRefund("a")).toBeNull();
  });

  it("says so when the browser keeps nothing", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(saveSentRefund("a", { cents: 1, reason: "", txHash: null, at: "" })).toBe(false);
  });
});
