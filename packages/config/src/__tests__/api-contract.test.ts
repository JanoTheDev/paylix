import { describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  OPERATOR_EVENT_NAMES,
  SDK_METHODS,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_NAMES,
  isWebhookEventName,
  type ApiOperation,
} from "../api-contract";

describe("webhook events", () => {
  it("keeps operator alerts out of what a team can subscribe to", () => {
    expect(WEBHOOK_EVENT_NAMES.filter((n) => n.startsWith("system."))).toEqual([]);
    expect(OPERATOR_EVENT_NAMES.every((n) => n.startsWith("system."))).toBe(true);
  });

  it("does not take inherited names for events", () => {
    expect(isWebhookEventName("payment.confirmed")).toBe(true);
    expect(isWebhookEventName("constructor")).toBe(false);
  });

  it("has examples that survive JSON unchanged", () => {
    for (const [name, spec] of Object.entries(WEBHOOK_EVENTS)) {
      expect(JSON.parse(JSON.stringify(spec.data)), name).toEqual(spec.data);
    }
  });
});

describe("error codes", () => {
  it("uses error statuses only", () => {
    for (const [code, spec] of Object.entries(API_ERROR_CODES)) {
      expect(spec.status, code).toBeGreaterThanOrEqual(400);
      expect(spec.status, code).toBeLessThan(600);
    }
  });
});

describe("SDK methods", () => {
  const operations = Object.entries(SDK_METHODS) as [string, ApiOperation][];

  it("sends an idempotency key on every POST and on nothing else", () => {
    for (const [name, op] of operations) {
      expect(op.idempotent === true, name).toBe(op.verb === "POST");
    }
  });

  it("only pages GET requests", () => {
    for (const [name, op] of operations) {
      if (op.list) expect(op.verb, name).toBe("GET");
      expect(op.path, name).toMatch(/^\/api\/[a-z/{}-]+$/i);
    }
  });
});
