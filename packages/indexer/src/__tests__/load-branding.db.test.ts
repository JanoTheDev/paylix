import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase, testServerUrl } from "./test-db";

describe.skipIf(!testServerUrl)("the logo in a mail", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    process.env.PUBLIC_APP_URL = "https://pay.example.com/";
    database = await createTestDatabase();
  }, 60_000);
  afterAll(() => database?.drop(), 60_000);

  it("has a whole address, also when it was uploaded here", async () => {
    const { loadEmailBranding } = await import("../emails/load-branding");
    const { sql } = database;
    for (const [id, logo] of [["a", "/uploads/logos/x.png"], ["b", "https://cdn.test/y.png"], ["c", ""]]) {
      await sql`INSERT INTO organization (id, name, slug) VALUES (${id}, ${id}, ${id})`;
      await sql`INSERT INTO merchant_profiles (organization_id, logo_url) VALUES (${id}, ${logo})`;
    }
    expect((await loadEmailBranding("a")).logoUrl).toBe("https://pay.example.com/uploads/logos/x.png");
    expect((await loadEmailBranding("b")).logoUrl).toBe("https://cdn.test/y.png");
    expect((await loadEmailBranding("c")).logoUrl).toBeNull();
  });
});
