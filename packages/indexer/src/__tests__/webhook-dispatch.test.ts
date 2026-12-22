import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("../config", () => ({
  parsePositiveIntEnv: (_name: string, fallback: number) => fallback,
  config: { databaseUrl: "postgres://x@127.0.0.1:9/x" },
}));
const { getNextRetryTime, signWebhookPayload } = await import("../webhook-dispatch");

describe("signWebhookPayload", () => {
  const mac = (secret: string, input: string) =>
    createHmac("sha256", secret).update(input).digest("hex");

  it("signs the timestamp and the exact payload", () => {
    expect(signWebhookPayload(["whsec_a"], '{"a":1}', 1700000000)).toBe(
      `t=1700000000,v1=${mac("whsec_a", '1700000000.{"a":1}')}`,
    );
  });

  it("puts the replaced secret last, where SDK 0.1.0 looks", () => {
    expect(signWebhookPayload(["new", "old"], "{}", 1)).toBe(
      `t=1,v1=${mac("new", "1.{}")},v1=${mac("old", "1.{}")}`,
    );
  });
});

describe("getNextRetryTime", () => {
  it("waits longer each time and stops after eight attempts", () => {
    const waits = [1, 2, 3, 4, 5, 6, 7].map((n) => Number(getNextRetryTime(n, 0)) / 60_000);
    expect(waits).toEqual([1, 5, 30, 120, 720, 1440, 1440]);
    expect(getNextRetryTime(8)).toBeNull();
  });
});
