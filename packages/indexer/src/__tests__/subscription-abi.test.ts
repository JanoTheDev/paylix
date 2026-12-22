import { readFileSync } from "node:fs";
import { toEventSelector, toFunctionSelector, type Abi, type AbiEvent, type AbiFunction } from "viem";
import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_MANAGER_ABI, VERSION_2_ABI } from "../subscription-abi";

const exported = JSON.parse(
  readFileSync(new URL("../../../contracts/abi/SubscriptionManager.json", import.meta.url), "utf8"),
) as Abi;

const describeItem = (item: Abi[number]) => {
  if (item.type === "function") {
    const outputs = item.outputs.map((o) => o.type).join(",");
    return `${item.name} ${toFunctionSelector(item as AbiFunction)} ${item.stateMutability.replace("pure", "view")} ${outputs}`;
  }
  const event = item as AbiEvent;
  return `${event.name} ${toEventSelector(event)} ${event.inputs.map((i) => (i.indexed ? 1 : 0)).join("")}`;
};

describe("the calls and events of the billing code", () => {
  it("are the ones the contract has", () => {
    const real = new Set(
      exported.filter((i) => i.type === "function" || i.type === "event").map(describeItem),
    );
    const used = [...SUBSCRIPTION_MANAGER_ABI, ...VERSION_2_ABI]
      .filter((i) => i.type !== "error")
      .map(describeItem);
    expect(used.filter((item) => !real.has(item))).toEqual([]);
  });
});
