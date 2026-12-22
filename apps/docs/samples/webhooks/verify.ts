import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyWebhook(
  payload: string,
  header: string,
  secret: string,
  now = Math.floor(Date.now() / 1000),
): boolean {
  const parts = header.split(",").map((part) => part.trim().split("="));
  const time = parts.find(([key]) => key === "t")?.[1];
  if (!secret || !time || !/^\d+$/.test(time) || Math.abs(now - Number(time)) > 300) return false;

  const expected = createHmac("sha256", secret).update(`${time}.${payload}`).digest();
  // There are two v1 values while a secret is being replaced.
  return parts.some(([key, value]) => {
    const given = Buffer.from((key === "v1" && value) || "", "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
