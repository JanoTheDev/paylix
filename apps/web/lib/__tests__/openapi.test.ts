import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { API_ERROR_CODES, SDK_METHODS } from "@paylix/config/api-contract";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/openapi.json/route";
import { buildOpenApi } from "../openapi";

const doc = buildOpenApi();

describe("OpenAPI file", () => {
  it("has every SDK method under its verb and path", () => {
    for (const [name, op] of Object.entries(SDK_METHODS)) {
      const operation = doc.paths[op.path]?.[op.verb.toLowerCase()];
      expect(operation?.["x-sdk-methods"], name).toContain(name);
    }
  });

  it("uses every operation id once", () => {
    const ids = Object.values(doc.paths).flatMap((p) =>
      Object.values(p).map((o) => o.operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("documents the limits the routes check", () => {
    const body = doc.paths["/api/products"].post.requestBody as {
      content: { "application/json": { schema: { required: string[]; properties: Record<string, unknown> } } };
    };
    const { required, properties } = body.content["application/json"].schema;
    expect([...required].sort()).toEqual(["name", "prices", "type"]);
    expect(properties.name).toEqual({ type: "string", minLength: 1, maxLength: 100 });
  });

  it("knows every error code the routes send", () => {
    const web = join(__dirname, "../..");
    const sent = ["app/api", "lib"]
      .flatMap((dir) => readdirSync(join(web, dir), { recursive: true, encoding: "utf8" }).map((f) => join(web, dir, f)))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/apiError\(\s*"(\w+)"/g)])
      .map((match) => match[1]);
    expect(sent.length).toBeGreaterThan(50);
    expect([...new Set(sent)].filter((code) => !(code in API_ERROR_CODES))).toEqual([]);
  });

  it("is served as JSON to any site", async () => {
    const res = GET();
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toEqual(JSON.parse(JSON.stringify(doc)));
  });
});
