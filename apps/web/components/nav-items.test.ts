import { expect, it } from "vitest";
import { sectionOf } from "./nav-items";

it("leaves a record for the list it belongs to", () => {
  expect(sectionOf("/customers")).toBe("/customers");
  expect(sectionOf("/customers/0b7c")).toBe("/customers");
  expect(sectionOf("/products/0b7c/edit")).toBe("/products");
});

it("goes to the overview when a page has no list", () => {
  expect(sectionOf("/user/settings")).toBe("/overview");
  expect(sectionOf("/settings-of-another-kind")).toBe("/overview");
});
