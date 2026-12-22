import { SDK_METHODS } from "@paylix/config/api-contract";
import { describe, expect, it } from "vitest";
import { EXAMPLE_BODIES } from "../../../docs/lib/api-examples";
import { bodySchema, buildOpenApi } from "../openapi";

// The pages show neither the shared error answers nor the events.
const LEFT_OUT = /^(4\d\d|default|webhooks|components)$/;

describe("the docs", () => {
  // Run this file with -u after a change to the API.
  it("draw their API pages from today's OpenAPI file", async () => {
    await expect(`${JSON.stringify(buildOpenApi(), (key, value) => (LEFT_OUT.test(key) ? undefined : value), 1)}\n`).toMatchFileSnapshot(
      "../../../docs/openapi.json",
    );
  });

  it.each(Object.keys(SDK_METHODS) as (keyof typeof SDK_METHODS)[])(
    "show a body that %s accepts",
    (method) => {
      const schema = bodySchema(method);
      expect(method in EXAMPLE_BODIES).toBe(schema !== undefined);
      if (schema) expect(schema.safeParse(EXAMPLE_BODIES[method]).error).toBeUndefined();
    },
  );
});
