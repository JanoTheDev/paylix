#!/usr/bin/env node
/**
 * Fails when a page of the last `next build` loads more JavaScript than it may.
 * Counts what the browser gets with the page. Code fetched later, such as the
 * wallets and the charts, is not in it: the lab measures checkout and portal
 * with everything.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/** Compressed KB. Raise one only when the page got something worth the wait. */
const DEFAULT_LIMIT = 230;
const LIMITS = {
  "/checkout/[sessionId]": 165,
  "/portal/[customerId]": 190,
  "/overview": 240,
  "/analytics": 230,
  "/settings": 250,
  "/products/new": 275,
  "/products/[id]/edit": 275,
};

const next = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.next");
const { pages } = JSON.parse(fs.readFileSync(path.join(next, "app-build-manifest.json"), "utf8"));

const sizes = new Map();
function size(file) {
  if (!sizes.has(file)) sizes.set(file, gzipSync(fs.readFileSync(path.join(next, file))).length);
  return sizes.get(file);
}

/** A page comes with the layout, loading and error files of every folder above it. */
function scripts(page) {
  const files = new Set(pages[page]);
  let folder = page;
  while (folder) {
    folder = folder.slice(0, folder.lastIndexOf("/"));
    for (const part of ["layout", "loading", "error", "not-found"]) {
      for (const file of pages[`${folder}/${part}`] ?? []) files.add(file);
    }
  }
  return [...files].filter((file) => file.endsWith(".js"));
}

const routes = Object.keys(pages)
  .filter((page) => page.endsWith("/page"))
  .map((page) => ({
    route: page.replace(/\/\([^)]+\)/g, "").slice(0, -"/page".length) || "/",
    kb: Math.round(scripts(page).reduce((sum, file) => sum + size(file), 0) / 1024),
  }))
  .sort((a, b) => b.kb - a.kb);

const problems = Object.keys(LIMITS)
  .filter((route) => !routes.some((r) => r.route === route))
  .map((route) => `${route} has a limit but is not in the build.`);
for (const { route, kb } of routes) {
  const limit = LIMITS[route] ?? DEFAULT_LIMIT;
  console.log(`${String(kb).padStart(4)} KB of ${limit}  ${route}`);
  if (kb > limit) problems.push(`${route} loads ${kb} KB of scripts, ${limit} are allowed.`);
}
for (const problem of problems) console.error(`::error::${problem}`);
if (problems.length > 0) process.exitCode = 1;
