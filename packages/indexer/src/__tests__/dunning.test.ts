import { describe, expect, it } from "vitest";
import { computeNextRetryAt, MAX_FAILED_CHARGES } from "../dunning";

describe("retry schedule", () => {
  it("waits 24, 72 and 168 hours, and the fourth failure is the last", () => {
    const last = new Date("2026-04-12T00:00:00Z");
    const hours = [1, 2, 3].map((n) => (computeNextRetryAt(n, last).getTime() - last.getTime()) / 3_600_000);
    expect(hours).toEqual([24, 72, 168]);
    expect(MAX_FAILED_CHARGES).toBe(4);
  });
});
