import { describe, expect, it } from "vitest";
import { securityHeaders } from "../security-headers";

const [all, ...secret] = securityHeaders();
const value = (key: string) => all.headers.find((h) => h.key === key)?.value ?? "";

describe("security headers", () => {
  it("no other site can frame a page, and no page can load foreign scripts", () => {
    const csp = value("Content-Security-Policy");
    expect(all.source).toBe("/:path*");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp.match(/script-src ([^;]*)/)?.[1]).toBe("'self' 'unsafe-inline'");
  });

  it("the address of a page that is opened by its link stays on this site", () => {
    expect(secret.map((s) => s.source)).toEqual(expect.arrayContaining(["/checkout/:path*", "/r/:path*"]));
    for (const page of secret) {
      expect(page.headers).toEqual([{ key: "Referrer-Policy", value: "same-origin" }]);
    }
  });
});
