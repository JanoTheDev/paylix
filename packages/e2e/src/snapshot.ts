/**
 * The lab never runs the working tree itself. It copies the sources it needs to
 * `.lab/<name>-<hash>`, links the installed node_modules into the copy and
 * builds there. So an edit made while a lab runs cannot break it, several labs
 * share one build, and an older commit can be tried with LAB_REF=<commit>.
 */
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BUILD_ENV } from "./env";

const exec = promisify(execFile);
export const E2E = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ROOT = path.join(E2E, "../..");
export const LAB_DIR = path.join(E2E, ".lab");

/** The address the lab's web app believes it has. Labs listen on other ports;
 * the test browser maps this one to them. It is compiled into the build. */
export const APP_PORT = 43100;
export const APP_URL = `http://localhost:${APP_PORT}`;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });

/** path -> content of every tracked or new file below `paths`. */
function readSources(paths: string[]): Map<string, Buffer> {
  const ref = process.env.LAB_REF;
  const list = ref
    ? git("ls-tree", "-r", "--name-only", "-z", ref, "--", ...paths)
    : git("ls-files", "-coz", "--exclude-standard", "--", ...paths);
  const files = new Map<string, Buffer>();
  const names = [...new Set(list.split("\0").filter(Boolean))].sort();
  if (!ref) {
    for (const name of names) {
      const file = path.join(ROOT, name);
      if (fs.existsSync(file)) files.set(name, fs.readFileSync(file));
    }
    return files;
  }
  const tar = execFileSync("git", ["cat-file", "--batch"], {
    cwd: ROOT,
    input: names.map((n) => `${ref}:${n}\n`).join(""),
    maxBuffer: 1 << 28,
  });
  let at = 0;
  for (const name of names) {
    const eol = tar.indexOf(10, at);
    const size = Number(tar.subarray(at, eol).toString().split(" ")[2]);
    files.set(name, tar.subarray(eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return files;
}

/** Links every installed package into the copy; workspace packages point at the copy. */
function linkModules(dir: string, workspace: string) {
  const from = path.join(ROOT, workspace, "node_modules");
  if (!fs.existsSync(from)) return;
  const to = path.join(dir, workspace, "node_modules");
  const link = (target: string, at: string) =>
    fs.symlinkSync(fs.realpathSync(target), at, "junction");
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    if (name.startsWith(".")) continue;
    if (!name.startsWith("@")) {
      link(path.join(from, name), path.join(to, name));
      continue;
    }
    fs.mkdirSync(path.join(to, name));
    for (const sub of fs.readdirSync(path.join(from, name))) {
      const at = path.join(to, name, sub);
      if (name === "@paylix") {
        fs.symlinkSync(path.join(dir, "packages", sub), at, "junction");
      } else {
        link(path.join(from, name, sub), at);
      }
    }
  }
}

/**
 * Returns the folder holding a finished copy of `paths`, building it when no
 * earlier run left one for the same content.
 */
export async function snapshot(
  name: string,
  paths: string[],
  salt: string,
  build: (dir: string) => Promise<void>,
): Promise<string> {
  const files = readSources(paths);
  const hash = createHash("sha256").update(salt);
  for (const [file, content] of files) hash.update(file).update("\0").update(content);
  const dir = path.join(LAB_DIR, `${name}-${hash.digest("hex").slice(0, 12)}`);
  const ready = path.join(dir, ".ready");
  const lock = `${dir}.lock`;

  fs.mkdirSync(LAB_DIR, { recursive: true });
  for (;;) {
    if (fs.existsSync(ready)) {
      touch(dir);
      return dir;
    }
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch {
      // Another run builds the same copy: wait for it, or take over if it died.
      let alive = true;
      try {
        process.kill(Number(fs.readFileSync(lock, "utf8")), 0);
      } catch {
        alive = false;
      }
      if (!alive) fs.rmSync(lock, { force: true });
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  try {
    if (fs.existsSync(ready)) return dir;
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [file, content] of files) {
      const at = path.join(dir, file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, content);
    }
    await build(dir);
    fs.writeFileSync(ready, "");
    prune();
    return dir;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Says that a copy is in use, so `prune` leaves it alone for another day. */
export const touch = (dir: string) => fs.utimesSync(path.join(dir, ".ready"), new Date(), new Date());

/**
 * Removes copies nobody used for a day, and those whose build failed that long
 * ago. Links in them go, what they point to stays.
 */
function prune() {
  for (const entry of fs.readdirSync(LAB_DIR)) {
    if (!/^[a-z]+-[0-9a-f]{12}$/.test(entry)) continue;
    const dir = path.join(LAB_DIR, entry);
    const used = fs.statSync(path.join(dir, ".ready"), { throwIfNoEntry: false }) ?? fs.statSync(dir, { throwIfNoEntry: false });
    if (used && Date.now() - used.mtimeMs > 86_400_000) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

const WEB_PATHS = ["apps/web", "packages/config", "packages/db", "packages/mailer", "pnpm-lock.yaml"];

const NEXT_CONFIG = `import config from "./next.config.app";
// One worker per CPU thread takes many gigabytes on a large machine.
export default { ...config, experimental: { ...config.experimental, cpus: 4 }, output: undefined, typescript: { ignoreBuildErrors: true }, eslint: { ignoreDuringBuilds: true } };
`;

/** A production build of the web app. `publicEnv` is compiled into it. */
export function webBuild(publicEnv: Record<string, string>) {
  return snapshot("web", WEB_PATHS, JSON.stringify([publicEnv, BUILD_ENV, NEXT_CONFIG]), async (dir) => {
    for (const w of WEB_PATHS.slice(0, 4)) linkModules(dir, w);
    const web = path.join(dir, "apps/web");
    // Types and lint have their own checks; here they would only cost time.
    fs.renameSync(path.join(web, "next.config.ts"), path.join(web, "next.config.app.ts"));
    fs.writeFileSync(path.join(web, "next.config.ts"), NEXT_CONFIG);
    await exec(process.execPath, [path.join(web, "node_modules/next/dist/bin/next"), "build"], {
      cwd: web,
      env: { ...cleanEnv(), ...BUILD_ENV, ...publicEnv, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
      maxBuffer: 1 << 28,
    }).catch((err) => {
      throw new Error(`next build failed (${err.signal ?? err.code}):\n${err.stdout}\n${err.stderr}`);
    });
    // Over a gigabyte, and never read again.
    fs.rmSync(path.join(web, ".next/cache"), { recursive: true, force: true });
  });
}

const APP_PATHS = ["packages/indexer", "packages/config", "packages/db", "packages/mailer", "pnpm-lock.yaml"];

/** The sources of the indexer and the migrations, which run without a build. */
export function appSources() {
  return snapshot("app", APP_PATHS, "", async (dir) => {
    for (const w of APP_PATHS.slice(0, 4)) linkModules(dir, w);
  });
}

/** The caller's environment without anything that configures Paylix. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const keep = /^(path|pathext|systemroot|comspec|windir|temp|tmp|tmpdir|home|userprofile|homedrive|homepath|appdata|localappdata|programdata|lang|os|processor_.*|number_of_processors)$/i;
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) => keep.test(k)),
  ) as NodeJS.ProcessEnv;
}
