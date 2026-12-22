import { describe, it, expect, vi } from "vitest";
import { requireActiveOrg } from "../require-active-org";

// The dashboard's mode comes from the network, which has no default.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_NETWORK = "base-sepolia";
});

describe("requireActiveOrg", () => {
  it("throws 401 when session is null", () => {
    expect(() => requireActiveOrg(null)).toThrow(/Unauthorized/);
  });

  it("throws 400 when activeOrganizationId is missing", () => {
    expect(() =>
      requireActiveOrg({
        user: { id: "u1" },
        session: { id: "s1", userId: "u1", activeOrganizationId: null },
      } as Parameters<typeof requireActiveOrg>[0]),
    ).toThrow(/active team/i);
  });

  it("returns organizationId when present", () => {
    expect(
      requireActiveOrg({
        user: { id: "u1" },
        session: {
          id: "s1",
          userId: "u1",
          activeOrganizationId: "org_123",
        },
      } as Parameters<typeof requireActiveOrg>[0]),
    ).toBe("org_123");
  });
});
