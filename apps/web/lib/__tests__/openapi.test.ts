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

  it("says the unit of every amount that is not in cents", () => {
    let seen = 0;
    const walk = (node: unknown, path: string) => {
      if (typeof node !== "object" || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        // Properties are named *amount*; a string is in the token's smallest unit.
        if (/amount/i.test(key) && path.endsWith("/properties")) {
          const field = JSON.stringify(value);
          if (field.includes('"type":"string"')) {
            seen++;
            expect(field, `${path}/${key}`).toContain("smallest unit");
          }
        }
        walk(value, `${path}/${key}`);
      }
    };
    walk(doc.paths, "");
    expect(seen).toBeGreaterThan(10);
    const faucet = JSON.stringify(doc.paths["/api/test/faucet"].post);
    expect(faucet.match(/Whole test USDC/g)).toHaveLength(2);
    expect(faucet).toContain('"maximum":1000');
  });

  it("lets answers hold more fields than it shows", () => {
    expect(JSON.stringify(doc)).not.toContain('"additionalProperties":false');
  });

  it("does not offer an immediate cancellation as one at the end of the period", () => {
    const body = JSON.stringify(doc.paths["/api/subscriptions/{id}/cancel"].post.requestBody);
    expect(body).toContain('"required":["when"]');
    expect(body).not.toContain("immediate");
  });

  it("lets a customer be deleted without a body", () => {
    expect(doc.paths["/api/customers/{id}/delete"].post.requestBody).toMatchObject({ required: false });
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
