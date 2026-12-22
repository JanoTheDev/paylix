import { DrizzleQueryError } from "drizzle-orm";
import { expect, it } from "vitest";
import { queryErrorText } from "./query-error";

it("keeps the query and its values out of the log", () => {
  const err = new DrizzleQueryError("insert into x", ["zelda@example.com"], new Error("too long"));
  expect(err.message).toContain("zelda@example.com");
  expect(queryErrorText(err)).toBe("too long");
  expect(queryErrorText(new Error("down"))).toBe("down");
  expect(queryErrorText("odd")).toBe("unknown error");
});
