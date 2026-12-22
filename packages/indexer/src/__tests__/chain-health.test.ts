import { expect, it } from "vitest";
import { worstStatus } from "../chain-health";

it.each([
  [["ok", "ok"], "ok"],
  [["ok", "starting"], "starting"],
  [["starting", "degraded", "ok"], "degraded"],
  [[], "starting"],
] as const)("%j is %s", (chains, whole) => {
  expect(worstStatus(chains.map((status) => ({ status })))).toBe(whole);
});
