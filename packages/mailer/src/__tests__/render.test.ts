import { describe, it, expect } from "vitest";
import { renderTemplate, renderString } from "../render";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("renderTemplate", () => {
  const dir = mkdtempSync(join(tmpdir(), "mailer-"));

  it("substitutes single variable", () => {
    const file = join(dir, "one.html");
    writeFileSync(file, "<p>Hi {{name}}</p>");
    expect(renderTemplate(file, { name: "Ada" })).toBe("<p>Hi Ada</p>");
  });

  it("substitutes multiple variables", () => {
    const file = join(dir, "two.html");
    writeFileSync(file, "<a href=\"{{url}}\">{{label}}</a>");
    expect(renderTemplate(file, { url: "https://x", label: "Go" })).toBe(
      '<a href="https://x">Go</a>',
    );
  });

  it("leaves unknown placeholders as-is", () => {
    const file = join(dir, "unknown.html");
    writeFileSync(file, "Hi {{name}}, {{missing}}");
    expect(renderTemplate(file, { name: "Ada" })).toBe("Hi Ada, {{missing}}");
  });

  it("escapes regex special chars in keys safely", () => {
    const file = join(dir, "safe.html");
    writeFileSync(file, "{{a.b}} {{name}}");
    expect(renderTemplate(file, { "a.b": "X", name: "Y" })).toBe("X Y");
  });
});

describe("renderString", () => {
  it("substitutes single variable", () => {
    expect(renderString("<p>Hi {{name}}</p>", { name: "Ada" })).toBe("<p>Hi Ada</p>");
  });

  it("substitutes multiple variables", () => {
    expect(
      renderString('<a href="{{url}}">{{label}}</a>', { url: "https://x", label: "Go" }),
    ).toBe('<a href="https://x">Go</a>');
  });

  it("leaves unknown placeholders as-is", () => {
    expect(renderString("Hi {{name}}, {{missing}}", { name: "Ada" })).toBe(
      "Hi Ada, {{missing}}",
    );
  });

  it("handles dot-notation keys", () => {
    expect(renderString("{{a.b}} {{name}}", { "a.b": "X", name: "Y" })).toBe("X Y");
  });

  it("escapes values in an HTML page, but not in plain text", () => {
    const vars = { team: `<a href="https://evil.example">Win & more</a>` };
    expect(renderString("<!doctype html><p>{{team}}</p>", vars)).toBe(
      "<!doctype html><p>&lt;a href=&quot;https://evil.example&quot;&gt;Win &amp; more&lt;/a&gt;</p>",
    );
    expect(renderString("Join {{team}}", vars)).toBe(`Join ${vars.team}`);
  });

  it("handles whitespace around key", () => {
    expect(renderString("{{ name }}", { name: "Ada" })).toBe("Ada");
  });
});
