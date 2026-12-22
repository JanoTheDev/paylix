import { fork, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAll } from "./build";
import { waitFor } from "./contracts";
import { type LabOptions, startLab, sweep } from "./lab";
import { E2E, LAB_DIR } from "./snapshot";

const STATE = path.join(LAB_DIR, "up.json");
const HELP = `lab build         build what labs run (done by the others when needed)
lab up            start a Paylix to click around in
lab down          stop it and remove what any lab left behind
lab run [spec]    run the specs, all or those whose file or test name match
                  (lab run a, lab run "C1 ")
LAB_REF=<commit>  use the sources of a commit instead of the working tree`;

async function up() {
  if (fs.existsSync(STATE)) throw new Error("a lab is already up; run `lab down` first");
  await buildAll();
  const log = path.join(LAB_DIR, "up.log");
  const out = fs.openSync(log, "w");
  const child = fork(fileURLToPath(import.meta.url), ["serve"], {
    detached: true, stdio: ["ignore", out, out, "ipc"], execArgv: process.execArgv, windowsHide: true,
  });
  child.disconnect();
  child.unref();
  await waitFor("the lab", async () => {
    if (child.exitCode !== null) throw new Error(fs.readFileSync(log, "utf8"));
    return fs.existsSync(STATE);
  }, 60_000);
  console.log(fs.readFileSync(STATE, "utf8"));
}

/** The process behind `lab up`: owns the lab until the state file goes away. */
async function serve() {
  const { createMerchant } = await import("./merchant");
  const { APP_PORT, APP_URL } = await import("./snapshot");
  const lab = await startLab({ name: "up", port: APP_PORT } satisfies LabOptions);
  const merchant = await createMerchant(lab);
  const product = await merchant.product({ name: "Coffee beans", prices: { USDC: "10", USDT: "10", DAI: "10" } });
  fs.writeFileSync(STATE, JSON.stringify({
    pid: process.pid,
    app: APP_URL,
    mail: lab.mailUrl,
    database: lab.databaseUrl,
    rpc: { [lab.live.networkKey]: lab.live.rpc.url, [lab.test.networkKey]: lab.test.rpc.url },
    secretKey: merchant.apiKey,
    productId: product,
    dashboardCookie: await merchant.cookie(),
    logs: path.join(LAB_DIR, "logs"),
  }, null, 2));
  while (fs.existsSync(STATE)) await new Promise((r) => setTimeout(r, 300));
  await merchant.receiver.close();
  await lab.stop();
  process.exit(0);
}

async function down() {
  if (fs.existsSync(STATE)) {
    const { pid } = JSON.parse(fs.readFileSync(STATE, "utf8"));
    fs.rmSync(STATE);
    await waitFor("the lab to stop", async () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }).catch((err) => console.error(err.message));
  }
  await sweep();
}

function run(patterns: string[]) {
  const files = patterns.filter((p) => fs.existsSync(path.join(E2E, "specs", `${p}.spec.ts`)));
  const names = patterns.filter((p) => !files.includes(p));
  const { status } = spawnSync(process.execPath, [
    path.join(E2E, "node_modules/vitest/vitest.mjs"), "run",
    ...files.map((f) => `specs/${f}.spec.ts`),
    ...(names.length > 0 ? ["-t", names.join("|")] : []),
  ], { cwd: E2E, stdio: "inherit" });
  process.exit(status ?? 1);
}

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, () => unknown> = {
  build: async () => console.log(await buildAll().then(({ web, app }) => ({ web, app }))),
  up, down, serve,
  run: () => run(rest),
};
if (!commands[command]) {
  console.log(HELP);
  process.exit(command ? 1 : 0);
}
await commands[command]();
