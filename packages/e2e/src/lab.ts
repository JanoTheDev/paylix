/**
 * Starts a whole Paylix on this machine: Postgres with the real migrations, a
 * live and a test chain with the real contracts, the production build of the
 * web app, the indexer and a mail catcher. Every lab is on its own, so tests
 * may stop its parts, break its RPC or move its clock.
 */
import { type ChildProcess, fork } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { NetworkKey } from "@paylix/config/networks";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import type { Abi, Address, Hex } from "viem";
import { buildAll } from "./build";
import {
  type ChainClient, type Deployed, docker, FOUNDRY, hasKeeperRole,
  hostPort, MAILPIT, POSTGRES, testClient, waitFor,
} from "./contracts";
import { BUILD_ENV, labKey } from "./env";
import { type RpcProxy, startRpcProxy } from "./rpc";
import { APP_URL, cleanEnv, E2E, LAB_DIR, touch } from "./snapshot";

const OWNER_LABEL = "paylix-lab.owner";

export type LabOptions = {
  /** Used in container and log names. */
  name?: string;
  /** Extra settings for the web app and the indexer. */
  env?: Record<string, string>;
  /** The network the checkout is built for. */
  network?: NetworkKey;
  /** Seconds between blocks. */
  blockTime?: number;
  /** Port of the web app; a free one when left out. */
  port?: number;
  /** Start without an indexer; the test starts its own. */
  indexer?: boolean;
};

export type LabChain = Deployed & {
  client: ChainClient;
  /** What Paylix uses to reach this chain. */
  rpc: RpcProxy;
  /** Stops and continues the chain itself. */
  container: string;
};

export type Mail = { ID: string; Subject: string; To: { Address: string }[]; Snippet: string };

export type Service = {
  process: ChildProcess;
  log: string;
  /** Asks it to finish its work and exit, as a container stop does. */
  stop: () => Promise<void>;
  /** Ends it at once, wherever it is. */
  kill: () => Promise<void>;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Removes containers whose lab process is gone; with `all`, every lab's. */
export async function sweep(all = false) {
  const list = await docker("ps", "-a", "--filter", `label=${OWNER_LABEL}`, "--format", `{{.ID}} {{.Label "${OWNER_LABEL}"}}`);
  const ids = list.split("\n").filter(Boolean).map((l) => l.split(" "))
    .filter(([, pid]) => all || !alive(Number(pid))).map(([id]) => id);
  // Labs that start together find the same ones; whoever comes second gets an error.
  if (ids.length > 0) await docker("rm", "-f", ...ids).catch(() => {});
}

/**
 * Below the ports that systems hand out by themselves (from 32768 or 49152): one
 * of those can go to a container or a connection before the web app takes it.
 */
async function freePort(): Promise<number> {
  for (;;) {
    const port = randomInt(20_000, 32_000);
    const server = net.createServer();
    const free = await new Promise<boolean>((r) => server.once("error", () => r(false)).listen(port, "127.0.0.1", () => r(true)));
    if (!free) continue;
    await new Promise((r) => server.close(r));
    return port;
  }
}

export type Lab = Awaited<ReturnType<typeof startLab>>;

export async function startLab(options: LabOptions = {}) {
  const { built, app, publicEnv, web: webCopy } = await buildAll(options.network);
  const web = path.join(webCopy, "apps/web");
  const swept = sweep();

  const id = `${options.name ?? "lab"}-${randomBytes(3).toString("hex")}`;
  const undo: (() => unknown)[] = [];
  const container = async (part: string, port: number, ...args: string[]) => {
    const name = `paylix-lab-${id}-${part}`;
    undo.push(() => docker("rm", "-f", name));
    await docker("run", "-d", "--name", name, "--label", `${OWNER_LABEL}=${process.pid}`, "-p", `127.0.0.1::${port}`, ...args);
    return { name, port: await hostPort(name, port) };
  };
  async function stop() {
    const steps = undo.splice(0).reverse();
    await Promise.allSettled(steps.map((s) => s()));
  }

  const inUse = setInterval(() => [app, webCopy].forEach(touch), 3_600_000).unref();
  undo.push(() => clearInterval(inUse));

  try {
    let clockOffset = 0;

    const startChain = async (deployed: Deployed): Promise<LabChain> => {
      const box = await container(
        deployed.networkKey, 8545, "--entrypoint", "anvil", FOUNDRY, "--host", "0.0.0.0", "--silent",
        "--chain-id", String(deployed.chainId), "--block-time", String(options.blockTime ?? 1),
      );
      const url = `http://127.0.0.1:${box.port}`;
      const client = testClient(url, deployed.networkKey);
      await waitFor("the chain", () => client.getChainId());
      await client.request({ method: "anvil_loadState", params: [built.states[deployed.networkKey]] } as never);
      const rpc = await startRpcProxy(url);
      undo.push(() => rpc.close());
      return { ...deployed, client, rpc, container: box.name };
    };

    const startDatabase = async () => {
      const box = await container("pg", 5432, "--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_PASSWORD=lab", "-e", "POSTGRES_DB=lab", POSTGRES, "-c", "fsync=off", "-c", "full_page_writes=off");
      const url = `postgresql://postgres:lab@127.0.0.1:${box.port}/lab`;
      const connect = () => postgres(url, { max: 5, onnotice: () => {}, connect_timeout: 2 });
      // The image starts Postgres once to set it up, then for good: only the
      // second one listens on TCP.
      const first = connect();
      await waitFor("Postgres", () => first`select 1`);
      // `now()` follows the lab's clock, in queries and in column defaults.
      await first.unsafe(`
        CREATE SCHEMA lab;
        CREATE TABLE lab.clock (shift interval NOT NULL);
        INSERT INTO lab.clock VALUES ('0');
        CREATE FUNCTION public.now() RETURNS timestamptz LANGUAGE sql STABLE
          AS 'SELECT pg_catalog.now() + (SELECT shift FROM lab.clock)';
        ALTER DATABASE lab SET search_path = public, pg_catalog;`);
      await first.end();
      // Drizzle changes how a client reads dates, so it gets its own.
      const second = connect();
      await migrate(drizzle(second), { migrationsFolder: path.join(app, "packages/db/migrations") });
      await second.end();
      const sql = connect();
      undo.push(() => sql.end({ timeout: 1 }));
      return { url, sql, container: box.name };
    };

    const startMail = async () => {
      const box = await container("mail", 1025, "-p", "127.0.0.1::8025", "-e", "MP_SMTP_AUTH_ACCEPT_ANY=1", "-e", "MP_SMTP_AUTH_ALLOW_INSECURE=1", MAILPIT);
      return { smtpPort: box.port, url: `http://127.0.0.1:${await hostPort(box.name, 8025)}` };
    };

    const [live, test, database, mail, webPort] = await Promise.all([
      ...built.chains.map(startChain), startDatabase(), startMail(), options.port ?? freePort(),
    ] as [Promise<LabChain>, Promise<LabChain>, ReturnType<typeof startDatabase>, ReturnType<typeof startMail>, Promise<number>]);
    const chains = [live, test];

    const env: Record<string, string> = {
      ...publicEnv,
      DATABASE_URL: database.url,
      BETTER_AUTH_SECRET: BUILD_ENV.BETTER_AUTH_SECRET,
      BETTER_AUTH_URL: APP_URL,
      PUBLIC_APP_URL: APP_URL,
      RELAYER_PRIVATE_KEY: labKey("relayer"),
      KEEPER_PRIVATE_KEY: labKey(hasKeeperRole(built.abi.manager) ? "keeper" : "relayer"),
      MOCK_USDC_MINTER_PRIVATE_KEY: labKey("deployer"),
      MAIL_DRIVER: "smtp",
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(mail.smtpPort),
      SMTP_USER: "lab",
      SMTP_PASS: "lab",
      SMTP_REQUIRE_TLS: "false",
      INVOICE_FROM_EMAIL: "invoices@paylix.test",
      MAIL_FROM: "Paylix <noreply@paylix.test>",
      OPERATOR_EMAIL: "operator@paylix.test",
      WEBHOOK_ALLOW_PRIVATE_URLS: "true",
      INDEXER_CONFIRMATIONS: "2",
      RPC_POLL_INTERVAL_MS: "500",
      KEEPER_INTERVAL_MS: "1000",
      BACKFILL_CHUNK_SIZE: "500",
      BACKFILL_DELAY_MS: "0",
      ...Object.fromEntries(chains.flatMap((c) => {
        const prefix = c.networkKey.replace(/-/g, "_").toUpperCase();
        return [
          [`${prefix}_RPC_URL`, c.rpc.url],
          [`${prefix}_PAYMENT_VAULT`, c.vault],
          [`${prefix}_SUBSCRIPTION_MANAGER`, c.manager],
        ];
      })),
      ...options.env,
    };

    const running = new Set<ChildProcess>();
    fs.mkdirSync(path.join(LAB_DIR, "logs"), { recursive: true });
    const service = (name: string, cwd: string, script: string, args: string[], extra: Record<string, string>): Service => {
      const log = path.join(LAB_DIR, "logs", `${options.name ?? "lab"}-${name}.log`);
      const out = fs.openSync(log, "w");
      const child = fork(script, args, {
        cwd,
        env: { ...cleanEnv(), ...env, ...extra },
        execArgv: [
          "--import", pathToFileURL(path.join(E2E, "src/clock.mjs")).href,
          ...(script.endsWith(".ts") ? ["--import", pathToFileURL(path.join(cwd, "node_modules/tsx/dist/loader.mjs")).href] : []),
        ],
        stdio: ["ignore", out, out, "ipc"],
        windowsHide: true,
      });
      fs.closeSync(out);
      child.send({ labClockOffset: clockOffset });
      running.add(child);
      let asked = false;
      const gone = new Promise<void>((r) => child.once("exit", (code, signal) => {
        running.delete(child);
        if (!asked && !name.startsWith("tool-")) fs.appendFileSync(log, `[Lab] It ended by itself: ${signal ?? `code ${code}`}\n`);
        r();
      }));
      const kill = async () => {
        asked = true;
        child.kill("SIGKILL");
        await gone;
      };
      undo.push(kill);
      return {
        process: child,
        log,
        kill,
        stop: async () => {
          asked = true;
          if (child.connected) child.send({ labStop: true });
          await gone;
        },
      };
    };

    const url = `http://127.0.0.1:${webPort}`;
    const startWeb = async (extra: Record<string, string> = {}) => {
      const s = service("web", web, path.join(web, "node_modules/next/dist/bin/next"), [
        "start", "-H", "127.0.0.1", "-p", String(webPort),
        // A test that waits a while must not send its next request down a connection that just closed.
        "--keepAliveTimeout", "600000",
      ], { NODE_ENV: "production", ...extra });
      await ready(s, async () => (await fetch(`${url}/api/system/indexer-status`)).ok);
      return s;
    };
    let indexers = 0;
    /** Resolves once it is watching the chains. */
    const startIndexer = async (extra: Record<string, string> = {}) => {
      const since = lab.now();
      const name = ++indexers === 1 ? "indexer" : `indexer-${indexers}`;
      const s = service(name, path.join(app, "packages/indexer"), path.join(app, "packages/indexer/src/index.ts"), [], extra);
      await ready(s, async () => {
        const rows = await database.sql`SELECT key, value FROM system_status WHERE key LIKE 'indexer\\_%' AND updated_at >= ${since}`;
        const value = (key: string) => rows.find((r) => r.key === key)?.value;
        // A chain whose RPC the test broke cannot be watched; the others must be.
        return value("indexer_heartbeat") === "ok" || chains.filter((c) => c.rpc.mode === "ok").every((c) =>
          JSON.parse(value(`indexer_chain_${c.networkKey}`) ?? "{}").status === "ok");
      });
      lab.indexer = s;
      return s;
    };
    const ready = async (s: Service, check: () => Promise<boolean>) => {
      try {
        await waitFor(path.basename(s.log), async () => {
          if (s.process.exitCode !== null) return "exited";
          return (await check()) && "ready";
        }, 60_000).then((state) => {
          if (state === "exited") throw new Error(`it exited with code ${s.process.exitCode}`);
        });
      } catch (err) {
        const tail = fs.readFileSync(s.log, "utf8").slice(-3000);
        throw new Error(`${path.basename(s.log)} did not start: ${(err as Error).message}\n${tail}`);
      }
    };

    /** Runs one of the indexer's own tools, such as "ops", and answers what it printed. */
    const tool = async (name: string, ...args: string[]) => {
      const s = service(`tool-${name}`, path.join(app, "packages/indexer"), path.join(app, `packages/indexer/src/${name}.ts`), args, {});
      if (s.process.exitCode === null) await new Promise((r) => s.process.once("exit", r));
      const output = fs.readFileSync(s.log, "utf8");
      if (s.process.exitCode !== 0) throw new Error(`${name} failed:\n${output.slice(-3000)}`);
      return output;
    };

    const lab = {
      id,
      tool,
      /** Where the web app listens. */
      url,
      /** The address it uses for itself, in links and cookies. */
      appUrl: APP_URL,
      live,
      test,
      abi: built.abi as { vault: Abi; manager: Abi },
      sql: database.sql,
      databaseUrl: database.url,
      databaseContainer: database.container,
      mailUrl: mail.url,
      web: null as unknown as Service,
      /** The one started last. */
      indexer: null as Service | null,
      startWeb,
      startIndexer,
      stop,

      /** The time everywhere in this lab. */
      now: () => new Date(Date.now() + clockOffset),

      /** Moves every clock forward: both chains, the database, web and indexer. */
      async advance(seconds: number) {
        clockOffset += seconds * 1000;
        await Promise.all([
          ...chains.map(async (c) => {
            await c.client.increaseTime({ seconds });
            await c.client.mine({ blocks: 1 });
          }),
          database.sql.begin(async (tx) => {
            await tx`UPDATE lab.clock SET shift = ${`${clockOffset} ms`}::interval`;
            // Nobody was away: without this the indexer looks dead until its next heartbeat.
            await tx`UPDATE system_status SET updated_at = updated_at + ${`${seconds} s`}::interval WHERE key LIKE '%heartbeat%'`;
          }),
        ]);
        for (const child of running) if (child.connected) child.send({ labClockOffset: clockOffset });
      },

      /** Resolves once the indexer has handled everything that is on this chain now. */
      async indexed(chain: LabChain) {
        const head = await chain.client.getBlockNumber();
        await waitFor(`the indexer to pass block ${head}`, async () => {
          const rows = await database.sql`SELECT value FROM system_status WHERE key LIKE ${`cursor%${chain.networkKey}%`}`;
          const cursors = rows.map((r) => BigInt(r.value));
          return cursors.length > 0 && cursors.every((c) => c >= head);
        });
      },

      /** What the indexer is doing, for the message of a test that waited for it in vain. */
      async indexerState(): Promise<string> {
        const p = lab.indexer?.process;
        const [status, queries, heads] = await Promise.all([
          database.sql`SELECT key, value, updated_at FROM system_status WHERE key LIKE 'cursor%' OR key LIKE 'indexer%'`,
          database.sql`SELECT state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocked_by, left(query, 200) AS query
            FROM pg_stat_activity WHERE datname = 'lab' AND state <> 'idle' AND pid <> pg_backend_pid()`,
          Promise.all(chains.map(async (c) => `${c.networkKey} ${await c.client.getBlockNumber()}`)),
        ]);
        return JSON.stringify({ exitCode: p?.exitCode, signal: p?.signalCode, now: lab.now(), heads, status, queries }, null, 1);
      },

      /** Mails sent to an address, newest first. */
      async mails(to: string): Promise<Mail[]> {
        const res = await fetch(`${mail.url}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
        return ((await res.json()) as { messages: Mail[] }).messages;
      },
      async mailBody(m: Mail): Promise<{ Text: string; HTML: string }> {
        return (await fetch(`${mail.url}/api/v1/message/${m.ID}`)).json() as never;
      },

      tokenAddress: (networkKey: string, symbol: string): Address =>
        chains.find((c) => c.networkKey === networkKey)!.tokens[symbol],
    };
    await swept;
    [lab.web] = await Promise.all([startWeb(), options.indexer === false ? null : startIndexer()]);
    return lab;
  } catch (err) {
    await stop();
    throw err;
  }
}

export type { Hex };
