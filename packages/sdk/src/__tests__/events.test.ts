import { fileURLToPath } from "node:url";
import { WEBHOOK_EVENTS } from "@paylix/config/api-contract";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const path = fileURLToPath(new URL("../events.ts", import.meta.url));
const program = ts.createProgram([path], { strict: true, target: ts.ScriptTarget.ES2022 });
const checker = program.getTypeChecker();
const source = program.getSourceFile(path);

function eventMap(): Map<string, string[]> {
  const map = new Map<string, string[]>();
  source?.forEachChild((node) => {
    if (!ts.isInterfaceDeclaration(node) || node.name.text !== "WebhookEventMap") return;
    for (const event of checker.getTypeAtLocation(node).getProperties()) {
      const data = checker.getTypeOfSymbolAtLocation(event, node);
      map.set(event.name, data.getProperties().map((p) => p.name).sort());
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
});
