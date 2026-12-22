import { fileURLToPath } from "node:url";
import { WEBHOOK_EVENTS } from "@paylix/config/api-contract";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const path = fileURLToPath(new URL("../events.ts", import.meta.url));
const program = ts.createProgram([path], { strict: true, target: ts.ScriptTarget.ES2022 });
const checker = program.getTypeChecker();
const source = program.getSourceFile(path);

const isNullable = (type: ts.Type) =>
  type.isUnion() && type.types.some((t) => (t.flags & ts.TypeFlags.Null) !== 0);

function eventMap(nullableOnly = false): Map<string, string[]> {
  const map = new Map<string, string[]>();
  source?.forEachChild((node) => {
    if (!ts.isInterfaceDeclaration(node) || node.name.text !== "WebhookEventMap") return;
    for (const event of checker.getTypeAtLocation(node).getProperties()) {
      const data = checker.getTypeOfSymbolAtLocation(event, node);
      map.set(event.name, data
        .getProperties()
        .filter((p) => !nullableOnly || isNullable(checker.getTypeOfSymbolAtLocation(p, node)))
        .map((p) => p.name)
        .sort());
    }
  });
  return map;
}

describe("webhook event types", () => {
  it("have the events and fields the server documents", () => {
    const server = Object.entries(WEBHOOK_EVENTS).map(
      ([name, spec]) => [name, Object.keys(spec.data).sort()] as const,
    );
    expect(eventMap()).toEqual(new Map(server));
  });

  it("allow null where the server sends it", () => {
    const nullable = eventMap(true);
    for (const [name, spec] of Object.entries(WEBHOOK_EVENTS)) {
      const nulls = Object.entries(spec.data).filter(([, v]) => v === null).map(([k]) => k);
      expect(nullable.get(name), name).toEqual(expect.arrayContaining(nulls));
    }
    // Its example has a date, but a cancelled subscription has none.
    expect(nullable.get("subscription.charged")).toContain("nextChargeDate");
  });
});
