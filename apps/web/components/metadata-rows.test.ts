import { expect, it } from "vitest";
import { blankRow, sameMetadata, toObject, toRows } from "./metadata-rows";

it("keeps rows that say what the saved value says", () => {
  const rows = [...toRows({ plan: "pro", seat: "3" }), blankRow()];
  expect(toObject(rows)).toEqual({ plan: "pro", seat: "3" });
  expect(sameMetadata(rows, { seat: "3", plan: "pro" })).toBe(true);
  expect(sameMetadata(rows, { plan: "pro" })).toBe(false);
  expect(sameMetadata(rows, { plan: "free", seat: "3" })).toBe(false);
});

it("starts with one empty row that is not saved", () => {
  expect(toRows({})).toHaveLength(1);
  expect(toObject(toRows({}))).toEqual({});
});

it("compares by own keys only", () => {
  expect(sameMetadata([], { toString: "x" })).toBe(false);
});
