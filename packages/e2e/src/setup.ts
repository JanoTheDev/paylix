import fs from "node:fs";
import path from "node:path";
import { buildAll } from "./build";
import { LAB_DIR } from "./snapshot";

/**
 * Builds once, before the spec files start side by side, and pins that build.
 * In a file: Linux refuses to start a process with a variable over 128 KB.
 */
export default async () => {
  const file = path.join(LAB_DIR, `build-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(await buildAll()));
  process.env.LAB_BUILD = file;
  return () => fs.rmSync(file, { force: true });
};
