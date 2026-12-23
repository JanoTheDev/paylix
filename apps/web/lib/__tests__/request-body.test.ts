import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";

const reached = vi.hoisted(() => vi.fn(async (request: Request) => Response.json(await request.json())));
vi.mock("@/lib/auth", () => ({ auth: { handler: reached } }));

import { POST as login } from "@/app/api/auth/[...all]/route";
import { POST as previewTax } from "@/app/api/tax/preview/route";
import { MAX_BODY_BYTES } from "@/lib/request-body";

const post = (body: string) =>
  new Request("http://test/api/x", { method: "POST", headers: { "content-type": "application/json" }, body });

it("stops reading a body that is too large, before the login sees it", async () => {
  const huge = JSON.stringify({ country: "DE", subtotalCents: 1, extra: "x".repeat(MAX_BODY_BYTES) });
  expect((await login(post(huge))).status).toBe(413);
  expect(reached).not.toHaveBeenCalled();
  expect((await previewTax(post(huge))).status).toBe(413);
});

it("hands a normal body on unchanged", async () => {
  const body = { email: "zoë@example.com", password: "x" };
  expect(await (await login(post(JSON.stringify(body)))).json()).toEqual(body);
  expect((await previewTax(post(JSON.stringify({ country: "DE", subtotalCents: 100 })))).status).toBe(200);
  expect((await previewTax(post("{"))).status).toBe(400);
});

it("no route reads a body without a limit", () => {
  const api = path.resolve(__dirname, "../../app/api");
  const unlimited = fs
    .readdirSync(api, { recursive: true, encoding: "utf8" })
    .filter((file) => path.basename(file) === "route.ts")
    .filter((file) => /request\.(json|text|arrayBuffer|blob|formData)\(\)/.test(fs.readFileSync(path.join(api, file), "utf8")));
  // The upload looks at the length first, and that is binding in HTTP.
  expect(unlimited).toEqual([path.join("upload", "logo", "route.ts")]);
});
