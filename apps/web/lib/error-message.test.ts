import { describe, expect, it } from "vitest";
import { errorMessage } from "./error-message";

describe("errorMessage", () => {
  it("reads the message of an API answer", () => {
    expect(errorMessage({ error: { code: "x", message: "Pick a wallet" } }, "Failed")).toBe(
      "Pick a wallet",
    );
    expect(errorMessage({ error: "Pick a wallet" }, "Failed")).toBe("Pick a wallet");
    expect(errorMessage(new Error("Pick a wallet"), "Failed")).toBe("Pick a wallet");
  });

  it("falls back for anything it cannot show", () => {
    for (const body of [null, undefined, {}, [], 5, "", { error: { code: "x" } }, { error: [1] }]) {
      expect(errorMessage(body, "Failed")).toBe("Failed");
    }
  });

  it("does not show that an answer was no JSON", () => {
    expect(errorMessage(new SyntaxError("Unexpected token '<'"), "Failed")).toBe("Failed");
  });

  it("explains a request that never arrived", () => {
    expect(errorMessage(new TypeError("Failed to fetch"), "Failed")).toMatch(/connection/);
  });
});
