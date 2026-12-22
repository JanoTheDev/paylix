import { describe, expect, it } from "vitest";
import { dateSchema } from "@/lib/api-schemas/shared";

describe("a date in a request", () => {
  it.each(["2026-01-01T10:00Z", "2026-01-01T10:00:00Z", "2026-01-01T10:00:00.123Z", "2028-02-29T00:00Z"])(
    "accepts %s",
    (date) => expect(dateSchema.safeParse(date).success).toBe(true),
  );

  it.each(["2026-01-01", "2026-02-29T10:00Z", "2026-01-01T25:00Z", "2026-01-01T10:00", "2026-01-01T10:00+02:00", "soon", ""])(
    "refuses %s",
    (date) => expect(dateSchema.safeParse(date).success).toBe(false),
  );
});
