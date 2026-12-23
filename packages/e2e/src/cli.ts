import { fork, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildAll } from "./build";
import { TEST, waitFor } from "./contracts";
import { type LabOptions, startLab, sweep } from "./lab";
import { E2E, LAB_DIR } from "./snapshot";

const STATE = path.join(LAB_DIR, "up.json");
const WARNING = "Never connect a real wallet to this Paylix: its chain is a copy on this machine, the wallet and the page see the public one.";
const HELP = `lab build         build what labs run (done by the others when needed)
lab up            start a Paylix to click around in
lab down          stop it and remove what any lab left behind
lab run [word]    run the specs: all, or the files and test names given. A file
                  and a name together: the tests of that name in that file
                  (lab run a, lab run "C1 ", lab run renewals "C4 ")
LAB_REF=<commit>  use the sources of a commit instead of the working tree`;

async function up() {
  if (fs.existsSync(STATE)) throw new Error("a lab is already up; run `lab down` first");
  await buildAll(TEST);
  const log = path.join(LAB_DIR, "up.log");
  const out = fs.openSync(log, "w");
  const child = fork(fileURLToPath(import.meta.url), ["serve"], {
    detached: true, stdio: ["ignore", out, out, "ipc"], execArgv: process.execArgv, windowsHide: true,
  });
  child.disconnect();
  const gone = new Promise((r) => child.once("exit", r));
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  try {
    const state = await waitFor("the lab", async () => (ended() ? "ended" : fs.existsSync(STATE) && "up"), 60_000);
    if (state === "ended") throw new Error("the lab ended while it started");
  } catch (err) {
    if (!ended()) child.kill("SIGKILL");
    await gone;
    fs.rmSync(STATE, { force: true });
    await sweep();
    throw new Error(`${(err as Error).message}\n${fs.readFileSync(log, "utf8")}`);
  }
  child.unref();
  console.log(fs.readFileSync(STATE, "utf8"));
  console.log(WARNING);
}

/** The process behind `lab up`: owns the lab until the state file goes away. */
async function serve() {
  const { createMerchant } = await import("./merchant");
  const { APP_PORT, APP_URL } = await import("./snapshot");
  // A test network only. The live one has the id and the token addresses of the
  // real Ethereum: a real wallet would sign for real money.
  const lab = await startLab({
    name: "up", port: APP_PORT, network: TEST,
    env: { ETHEREUM_PAYMENT_VAULT: "", ETHEREUM_SUBSCRIPTION_MANAGER: "", ETHEREUM_RPC_URL: "" },
  } satisfies LabOptions);
  const merchant = await createMerchant(lab, { livemode: false });
  const product = await merchant.product({ name: "Coffee beans" });
  fs.writeFileSync(STATE, JSON.stringify({
    pid: process.pid,
    app: APP_URL,
    mail: lab.mailUrl,
    database: lab.databaseUrl,
    rpc: { [lab.test.networkKey]: lab.test.rpc.url },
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
    }).catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
  }
  await sweep();
}

function run(patterns: string[]) {
  const files = patterns.filter((p) => fs.existsSync(path.join(E2E, "specs", `${p}.spec.ts`)));
  const names = patterns.filter((p) => !files.includes(p));
  const report = path.join(LAB_DIR, `run-${process.pid}.json`);
  const { status } = spawnSync(process.execPath, [
    "--import", pathToFileURL(path.join(E2E, "src/worker-exits.mjs")).href,
    path.join(E2E, "node_modules/vitest/vitest.mjs"), "run", "--reporter=default", "--reporter=json", `--outputFile.json=${report}`,
    ...files.map((f) => `specs/${f}.spec.ts`),
    // A name is taken as it is, also one with brackets.
    ...(names.length > 0 ? ["-t", names.map((n) => n.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")] : []),
  ], { cwd: E2E, stdio: "inherit" });
  if (status !== 0) {
    fs.rmSync(report, { force: true });
    process.exit(status ?? 1);
  }
  // Vitest is content when a name matches nothing.
  const { testResults } = JSON.parse(fs.readFileSync(report, "utf8")) as {
    testResults: { assertionResults: { status: string; fullName: string }[] }[];
  };
  fs.rmSync(report);
  const ran = testResults.flatMap((f) => f.assertionResults).filter((t) => t.status === "passed");
  const unknown = names.filter((n) => !ran.some((t) => t.fullName.includes(n)));
  if (ran.length === 0 || unknown.length > 0) {
    console.error(`no test ran for: ${unknown.join(", ") || "this selection"}`);
    process.exit(1);
  }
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
