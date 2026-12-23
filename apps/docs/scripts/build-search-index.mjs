#!/usr/bin/env node
/**
 * Reads every page the way React would, without a browser, and writes
 * public/search-index.json, public/llms.txt and public/llms-full.txt from it.
 * One source, so search anchors and the text for language models cannot drift
 * from the pages.
 *
 * It fails on a link or anchor that leads nowhere, on a heading without an id
 * or with one used twice, and on a page missing from the menu. `--check` does
 * only that and writes nothing.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(docsDir); // lib/samples.ts reads samples/ from here
const nodeRequire = createRequire(import.meta.url);

// ── Load a page as a tree of { type, props, children } ─────────────

const Fragment = "fragment";
const h = (type, props, ...children) => {
  const kids = children.flat(Infinity).filter((c) => c !== null && c !== undefined && typeof c !== "boolean");
  if (typeof type === "function") {
    const inner = kids.length > 1 ? kids : kids[0];
    return type({ ...props, ...(kids.length ? { children: inner } : {}) });
  }
  return { type, props: props ?? {}, children: kids };
};
// The building blocks stay names here; everything else really runs.
const blocks = new Proxy({}, { get: (_, name) => (name === "ApiGroup" ? load(resolve("@/components/docs/api-group")).ApiGroup : name) });

function resolve(id) {
  const base = id.startsWith("@/")
    ? path.join(docsDir, id.slice(2))
    : path.join(docsDir, "../../packages/config/src", id.slice("@paylix/config/".length));
  return [base, `${base}.ts`, `${base}.tsx`].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
}

const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const source = fs.readFileSync(file, "utf8");
  if (file.endsWith(".json")) return JSON.parse(source);
  const code = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: "h",
      jsxFragmentFactory: "Fragment",
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  cache.set(file, module.exports);
  const requireFrom = (id) => {
    if (id === "@/components/docs") return blocks;
    if (id === "next/link") return { __esModule: true, default: "a" };
    if (id.startsWith("@/") || id.startsWith("@paylix/config/")) return load(resolve(id));
    return nodeRequire(id);
  };
  new Function("require", "module", "exports", "h", "Fragment", code)(requireFrom, module, module.exports, h, Fragment);
  return module.exports;
}

const { PAGES, NAV_GROUPS } = load(resolve("@/lib/nav"));
const { slugify } = load(resolve("@/lib/slugify"));
const { readSample } = load(resolve("@/lib/samples"));

// ── Read the tree ──────────────────────────────────────────────────

const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*|`/g, "");
const text = (node) =>
  node === null || node === undefined || typeof node === "boolean"
    ? ""
    : Array.isArray(node)
      ? node.map(text).join("")
      : typeof node === "object"
        ? text(node.children)
        : String(node);

const problems = [];

function readPage(route) {
  const file = path.join(docsDir, "app", route, "page.tsx");
  const { default: Page, metadata } = load(file);
  const page = { path: route, title: "", description: undefined, headings: [], terms: [], links: [], markdown: [] };
  const ids = new Set();
  const say = (line) => page.markdown.push(line);

  const inline = (node) => {
    const raw = Array.isArray(node) ? node.map(inline).join("") : typeof node === "object" && node ? wrap(node) : text(node);
    for (const [, href] of raw.matchAll(/\]\(([^)]+)\)/g)) page.links.push(href);
    return raw;
  };
  const wrap = (node) => {
    const body = inline(node.children);
    if (node.type === "a") return `[${body}](${node.props.href})`;
    if (node.type === "code") return `\`${body}\``;
    return body;
  };

  const heading = (node, level) => {
    const label = text(node.children).trim();
    const id = node.props.id ?? (node.children.length === 1 && typeof node.children[0] === "string" ? slugify(label) : null);
    if (!id) problems.push(`${route}: heading "${label}" needs an id`);
    if (ids.has(id)) problems.push(`${route}: id "${id}" is used twice`);
    ids.add(id);
    page.headings.push({ text: label, anchor: id });
    say(`${"#".repeat(level)} ${label}`);
  };

  const row = (cells) => {
    const anchor = page.headings.at(-1)?.anchor;
    const term = plain(text(cells[0])).trim();
    if (term && !page.terms.some((t) => t.text === term)) page.terms.push({ text: term, anchor });
    say(`| ${cells.map((c) => inline(c).replace(/[\\|]/g, "\\$&")).join(" | ")} |`);
  };

  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== "object" || node === null) {
      if (String(node).trim()) say(inline(node));
      return;
    }
    const { type, props, children } = node;
    switch (type) {
      case "PageHeading":
        page.title = props.title;
        page.description = props.description ? plain(text(props.description)) : undefined;
        say(`# ${props.title}`);
        if (props.description) say(inline(props.description));
        return;
      case "SectionHeading": return heading(node, 2);
      case "SubsectionHeading": return heading(node, 3);
      case "P": return say(inline(children));
      case "Callout": return say(`> ${props.title ? `**${props.title}** ` : ""}${inline(children)}`);
      case "List":
        return say(props.items.map((item, i) => `${props.ordered ? `${i + 1}.` : "-"} ${inline(item)}`).join("\n"));
      case "Table": {
        const from = page.markdown.length;
        say(`| ${props.head.join(" | ")} |\n|${" --- |".repeat(props.head.length)}`);
        props.rows.forEach(row);
        page.markdown.push(page.markdown.splice(from).join("\n"));
        return;
      }
      case "CodeBlock":
        return say(`${props.filename ? `${props.filename}\n` : ""}\`\`\`${props.language ?? "ts"}\n${text(children).trim()}\n\`\`\``);
      case "Sample":
        return say(`${props.as ? `${props.as}\n` : ""}\`\`\`${props.file.split("#")[0].split(".").pop()}\n${readSample(props.file)}\n\`\`\``);
      case "a":
        page.links.push(props.href);
        say(`- [${text(children[0] ?? "").trim()}](${props.href}) ${text(children.slice(1)).trim()}`);
        return;
      default:
        if (/^[A-Z]/.test(type)) problems.push(`${route}: <${type}> is not known to this script`);
        return walk(children);
    }
  };
  walk(Page());
  if (!metadata?.title && route !== "/") problems.push(`${route}: no metadata title`);
  if (!page.title) problems.push(`${route}: no PageHeading`);
  return page;
}

// ── Check ──────────────────────────────────────────────────────────

const onDisk = fs
  .readdirSync(path.join(docsDir, "app"), { recursive: true })
  .map((f) => String(f).replace(/\\/g, "/"))
  .filter((f) => f === "page.tsx" || f.endsWith("/page.tsx"))
  .map((f) => `/${f.replace(/\/?page\.tsx$/, "")}`);
const listed = PAGES.map((p) => p.href);
for (const route of onDisk) if (!listed.includes(route)) problems.push(`${route}: not in lib/nav.ts`);
for (const route of listed) if (!onDisk.includes(route)) problems.push(`${route}: in lib/nav.ts but there is no page`);

const pages = listed.filter((r) => onDisk.includes(r)).map(readPage);
const anchors = new Map(pages.map((p) => [p.path, new Set(p.headings.map((x) => x.anchor))]));
const publicFiles = new Set(["/llms.txt", "/llms-full.txt"]);
for (const page of pages) {
  for (const href of page.links) {
    if (/^(https?:|mailto:)/.test(href) || publicFiles.has(href)) continue;
    const [target, anchor] = href.split("#");
    const known = anchors.get(target || page.path);
    if (!known) problems.push(`${page.path}: link to ${href}, which is no page`);
    else if (anchor && !known.has(anchor)) problems.push(`${page.path}: link to ${href}, which is no heading`);
  }
}
if (problems.length) {
  console.error(`[docs] ${problems.length} problems\n${problems.join("\n")}`);
  process.exit(1);
}

// ── Write ──────────────────────────────────────────────────────────

if (!process.argv.includes("--check")) {
  // Git keeps no empty folder, so a fresh clone has no public/.
  fs.mkdirSync(path.join(docsDir, "public"), { recursive: true });
  const write = (name, content) => fs.writeFileSync(path.join(docsDir, "public", name), content);
  write(
    "search-index.json",
    `[\n${pages.map(({ path, title, description, headings, terms }) => JSON.stringify({ title, description, path, headings, terms })).join(",\n")}\n]\n`,
  );
  write(
    "llms.txt",
    `# Paylix\n> ${pages[0].description}\n\nThe whole documentation in one file: /llms-full.txt\n${NAV_GROUPS.map(
      ({ group, items }) =>
        `\n## ${group}\n${items.map(({ href, label }) => `- [${label}](${href}): ${pages.find((p) => p.path === href).description ?? ""}`).join("\n")}\n`,
    ).join("")}`,
  );
  write("llms-full.txt", `${pages.map((p) => `<!-- ${p.path} -->\n${p.markdown.join("\n\n")}`).join("\n\n")}\n`);
}
console.log(`[docs] ${pages.length} pages, ${pages.reduce((n, p) => n + p.links.length, 0)} links and every anchor checked`);
