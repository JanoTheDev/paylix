import { describe, it, expect } from "vitest";
import { createHmac } from "crypto";
import { WebhookVerificationError, webhooks } from "../webhooks";

describe("webhooks.verify", () => {
  const secret = "whsec_test_secret_123";
  const payload = '{"event":"payment.confirmed","data":{}}';

  function sign(body: string, key: string): string {
    return signV1(body, key, Math.floor(Date.now() / 1000));
  }

  it("returns true for valid signature", () => {
    const signature = sign(payload, secret);
    expect(webhooks.verify({ payload, signature, secret })).toBe(true);
  });

  it("returns false for invalid signature", () => {
    expect(webhooks.verify({ payload, signature: "sha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef", secret })).toBe(false);
  });

  it("returns false for a bare digest without t and v1", () => {
    const hmac = createHmac("sha256", secret).update(payload).digest("hex");
    expect(webhooks.verify({ payload, signature: hmac, secret })).toBe(false);
  });

  it("returns false for tampered payload", () => {
    const signature = sign(payload, secret);
    const tampered = '{"event":"payment.confirmed","data":{"hacked":true}}';
    expect(webhooks.verify({ payload: tampered, signature, secret })).toBe(false);
  });

  it("returns false for wrong secret", () => {
    const signature = sign(payload, secret);
    expect(webhooks.verify({ payload, signature, secret: "wrong_secret" })).toBe(false);
  });

  it("works with Buffer payload", () => {
    const bufPayload = Buffer.from(payload, "utf-8");
    const signature = sign(payload, secret);
    expect(webhooks.verify({ payload: bufPayload, signature, secret })).toBe(true);
  });

  // ---- Timestamped v1 format ----

  function signV1(body: string, key: string, ts: number): string {
    const hmac = createHmac("sha256", key).update(`${ts}.${body}`).digest("hex");
    return `t=${ts},v1=${hmac}`;
  }

  it("accepts a fresh v1 signature", () => {
    const ts = 2_000_000_000;
    const signature = signV1(payload, secret, ts);
    expect(
      webhooks.verify({ payload, signature, secret, nowSeconds: ts + 10 }),
    ).toBe(true);
  });

  it("rejects a v1 signature older than the window", () => {
    const ts = 2_000_000_000;
    const signature = signV1(payload, secret, ts);
    expect(
      webhooks.verify({
        payload,
        signature,
        secret,
        nowSeconds: ts + 600, // 10 min > default 5 min
      }),
    ).toBe(false);
  });

  it("respects a custom maxAgeSeconds window", () => {
    const ts = 2_000_000_000;
    const signature = signV1(payload, secret, ts);
    expect(
      webhooks.verify({
        payload,
        signature,
        secret,
        nowSeconds: ts + 1000,
        maxAgeSeconds: 2000,
      }),
    ).toBe(true);
  });

  it("rejects v1 with tampered body", () => {
    const ts = 2_000_000_000;
    const signature = signV1(payload, secret, ts);
    const tampered = '{"event":"payment.confirmed","data":{"hacked":true}}';
    expect(
      webhooks.verify({
        payload: tampered,
        signature,
        secret,
        nowSeconds: ts,
      }),
    ).toBe(false);
  });

  it("rejects v1 with wrong secret", () => {
    const ts = 2_000_000_000;
    const signature = signV1(payload, secret, ts);
    expect(
      webhooks.verify({
        payload,
        signature,
        secret: "wrong",
        nowSeconds: ts,
      }),
    ).toBe(false);
  });

  it("rejects v1 with non-numeric timestamp", () => {
    const signature = `t=abc,v1=${createHmac("sha256", secret)
      .update("abc." + payload)
      .digest("hex")}`;
    expect(webhooks.verify({ payload, signature, secret })).toBe(false);
  });

  it("rejects malformed combined header", () => {
    expect(
      webhooks.verify({
        payload,
        signature: "t=2000000000",
        secret,
      }),
    ).toBe(false);
  });

  it("rejects empty signature", () => {
    expect(webhooks.verify({ payload, signature: "", secret })).toBe(false);
  });

  it("refuses the old sha256= form, which could be replayed for ever", () => {
    const digest = createHmac("sha256", secret).update(payload).digest("hex");
    expect(webhooks.verify({ payload, signature: `sha256=${digest}`, secret })).toBe(false);
  });

  it.each(["", undefined, null])("refuses the secret %j, even with a matching signature", async (bad) => {
    const params = {
      payload,
      signature: sign(payload, ""),
      secret: bad as unknown as string,
    };
    expect(webhooks.verify(params)).toBe(false);
    expect(await webhooks.verifyAsync(params)).toBe(false);
  });

  it.each([undefined, null, ["t=1,v1=a"]])("returns false for the header %j", (header) => {
    expect(
      webhooks.verify({ payload, signature: header as unknown as string, secret }),
    ).toBe(false);
  });

  it("returns false when the body was already parsed", () => {
    const body = JSON.parse(payload) as string;
    expect(webhooks.verify({ payload: body, signature: sign(payload, secret), secret })).toBe(false);
  });

  it("accepts either secret while one is being rotated", () => {
    const ts = 2_000_000_000;
    const v1 = (key: string) => signV1(payload, key, ts).split(",")[1];
    const signature = `t=${ts},${v1("new")},${v1("old")}`;
    const check = (key: string) =>
      webhooks.verify({ payload, signature, secret: key, nowSeconds: ts });
    expect([check("new"), check("old"), check("other")]).toEqual([true, true, false]);
  });
});

describe("webhooks.sign and webhooks.parse", () => {
  const secret = "whsec_test_secret_123";
  const event = {
    id: "evt-1",
    event: "payment.confirmed",
    livemode: false,
    timestamp: "2026-01-15T12:00:00.000Z",
    data: { paymentId: "pay-1", amount: 1000 },
  };
  const signed = (body: unknown) => {
    const payload = JSON.stringify(body);
    return { payload, secret, signature: webhooks.sign({ payload, secret }) };
  };

  it("signs like the server does", () => {
    const digest = createHmac("sha256", secret).update("1700000000.hi").digest("hex");
    expect(webhooks.sign({ payload: "hi", secret, timestampSeconds: 1_700_000_000 })).toBe(
      `t=1700000000,v1=${digest}`,
    );
    expect(() => webhooks.sign({ payload: "hi", secret: "" })).toThrow("secret is required");
  });

  it("returns the event, typed by its name", () => {
    const parsed = webhooks.parse(signed(event));
    expect(parsed).toEqual(event);
    if (parsed.event === "payment.confirmed") {
      const amount: number = parsed.data.amount;
      expect(amount).toBe(1000);
    }
  });

  it("passes on an event this version does not know", () => {
    expect(webhooks.parse(signed({ ...event, event: "new.event" })).event).toBe("new.event");
  });

  it.each([
    ["a wrong signature", { ...signed(event), signature: "t=1,v1=00" }],
    ["no header", { ...signed(event), signature: null }],
    ["no secret", { ...signed(event), secret: undefined }],
    ["another body", signed([1])],
    ["null", signed(null)],
    ["no event id", signed({ ...event, id: undefined })],
  ])("throws on %s", (_name, params) => {
    expect(() => webhooks.parse(params)).toThrow(WebhookVerificationError);
  });
});
