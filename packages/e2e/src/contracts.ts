/**
 * Compiles the real contracts, deploys them with the real deploy scripts onto
 * two fresh chains and keeps the state of those chains. A lab loads that state,
 * so it starts in a second. Built once per version of the contracts.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { NETWORKS, type NetworkKey, type TokenConfig } from "@paylix/config/networks";
import {
  type Abi,
  type Address,
  createTestClient,
  type Hex,
  http,
  parseAbi,
  publicActions,
  walletActions,
} from "viem";
import { E2E, snapshot } from "./snapshot";
import { labAccount, labKey } from "./env";

const exec = promisify(execFile);
export const FOUNDRY = "ghcr.io/foundry-rs/foundry:v1.5.1";
export const POSTGRES = "postgres:16-alpine";
export const MAILPIT = "axllent/mailpit:v1.35.1";
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

/** The live chain has every kind of token, the test chain the repo's own MockUSDC. */
export const LIVE: NetworkKey = "ethereum";
export const TEST: NetworkKey = "base-sepolia";

export const labTokenAbi = parseAbi([
  "function init(string,string,string,uint8,uint8)",
  "function mint(address,uint256)",
  "function setBlocked(address,bool)",
  "function approve(address,uint256)",
  "function transfer(address,uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function nonces(address) view returns (uint256)",
]);

export type Deployed = {
  networkKey: NetworkKey;
  chainId: number;
  vault: Address;
  manager: Address;
  /** Address of each accepted token by symbol. */
  tokens: Record<string, Address>;
};
export type Contracts = {
  chains: Deployed[];
  states: Record<string, Hex>;
  abi: { vault: Abi; manager: Abi };
};

const KIND = { eip2612: 0, "dai-permit": 1, permit2: 2, none: 2 } as const;

export const testClient = (url: string, networkKey: NetworkKey) =>
  createTestClient({
    mode: "anvil",
    chain: NETWORKS[networkKey].viemChain,
    transport: http(url, { retryCount: 0 }),
    pollingInterval: 100,
  })
    .extend(publicActions)
    .extend(walletActions);
export type ChainClient = ReturnType<typeof testClient>;

export async function docker(...args: string[]): Promise<string> {
  const { stdout } = await exec("docker", args, { maxBuffer: 1 << 28 });
  return stdout.trim();
}

export async function hostPort(container: string, port: number): Promise<number> {
  return Number((await docker("port", container, String(port))).split("\n")[0].split(":").pop());
}

export async function waitFor<T>(
  what: string | (() => string | Promise<string>),
  check: () => Promise<T | false | null | undefined>,
  timeoutMs = 30_000,
  everyMs = 100,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
      last = undefined;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
  const why = last instanceof Error ? `: ${last.message}` : "";
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${typeof what === "string" ? what : await what()}${why}`, { cause: last });
}

export async function contracts(): Promise<Contracts> {
  // Now, because it can take longer than a lab may take to start.
  await Promise.all([POSTGRES, MAILPIT, FOUNDRY].map((image) =>
    docker("image", "inspect", image).catch(() => docker("pull", image))));
  // The lab's own part always comes from the working tree, also with LAB_REF.
  const own = ["contracts/LabToken.sol", "contracts/permit2.hex", "contracts/multicall3.hex", "src/contracts.ts", "src/env.ts"]
    .map((f) => fs.readFileSync(path.join(E2E, f), "utf8"))
    .concat(JSON.stringify([LIVE, TEST].map((key) => [NETWORKS[key].chainId, NETWORKS[key].environment, NETWORKS[key].tokens])))
    .join();
  const dir = await snapshot("contracts", ["packages/contracts"], own, build);
  return JSON.parse(fs.readFileSync(path.join(dir, "deployed.json"), "utf8"));
}

async function build(dir: string) {
  const project = path.join(dir, "packages/contracts");
  fs.copyFileSync(
    path.join(E2E, "contracts/LabToken.sol"),
    path.join(project, "src/LabToken.sol"),
  );
  fs.rmSync(path.join(project, "test"), { recursive: true, force: true });
  const box = `paylix-lab-build-${randomBytes(3).toString("hex")}`;
  await docker("run", "-d", "--rm", "--name", box, "--user", "root", "-p", "127.0.0.1::8545", "-p", "127.0.0.1::8546", "--entrypoint", "sleep", FOUNDRY, "900");
  try {
    await docker("cp", project, `${box}:/work`);
    await docker("exec", "-w", "/work", box, "forge", "build");
    await docker("cp", `${box}:/work/out`, path.join(dir, "out"));
    const artifact = (name: string) =>
      JSON.parse(fs.readFileSync(path.join(dir, "out", `${name}.sol`, `${name}.json`), "utf8"));

    const chains = await Promise.all([
      deploy(box, 8545, LIVE, artifact("LabToken").deployedBytecode.object, artifact("SubscriptionManager").abi),
      deploy(box, 8546, TEST, artifact("LabToken").deployedBytecode.object, artifact("SubscriptionManager").abi),
    ]);
    const result: Contracts = {
      chains: chains.map((c) => c.deployed),
      states: Object.fromEntries(chains.map((c) => [c.deployed.networkKey, c.state])),
      abi: { vault: artifact("PaymentVault").abi, manager: artifact("SubscriptionManager").abi },
    };
    fs.writeFileSync(path.join(dir, "deployed.json"), JSON.stringify(result));
  } finally {
    await docker("kill", box).catch(() => {});
  }
}

async function deploy(box: string, port: number, networkKey: NetworkKey, tokenCode: Hex, managerAbi: Abi) {
  const network = NETWORKS[networkKey];
  await docker("exec", "-d", box, "anvil", "--host", "0.0.0.0", "--port", String(port), "--chain-id", String(network.chainId), "--silent");
  const chain = testClient(`http://127.0.0.1:${await hostPort(box, port)}`, networkKey);
  await waitFor("anvil", () => chain.getChainId());

  const owner = labAccount("owner");
  const deployer = labAccount("deployer");
  for (const name of ["owner", "deployer", "relayer", "keeper", "other-keeper"]) {
    await chain.setBalance({ address: labAccount(name).address, value: 10n ** 21n });
  }
  await chain.setCode({
    address: PERMIT2,
    bytecode: fs.readFileSync(path.join(E2E, "contracts/permit2.hex"), "utf8").trim() as Hex,
  });

  // Browsers put their reads together through this contract. The file is its
  // creation code; running it as a call answers the code to install.
  const { data: multicall } = await chain.call({
    data: fs.readFileSync(path.join(E2E, "contracts/multicall3.hex"), "utf8").trim() as Hex,
  });
  await chain.setCode({ address: "0xcA11bde05977b3631167028862bE2a173976CA11", bytecode: multicall! });

  const tokens: Record<string, Address> = {};
  for (const token of Object.values(network.tokens) as TokenConfig[]) {
    if (!token.address) continue;
    tokens[token.symbol] = token.address;
    await chain.setCode({ address: token.address, bytecode: tokenCode });
    await write(chain, deployer, token.address, labTokenAbi, "init", [
      token.name, token.symbol, token.eip712Version, token.decimals, KIND[token.signatureScheme],
    ]);
  }

  const script = network.environment === "mainnet" ? "DeployMainnet" : "DeployTestnet";
  const env = {
    DEPLOYER_PRIVATE_KEY: labKey("deployer"),
    PLATFORM_WALLET: labAccount("platform").address,
    RELAYER_ADDRESS: labAccount("relayer").address,
    KEEPER_ADDRESS: labAccount("keeper").address,
    MULTISIG_OWNER: owner.address,
    USDC_ADDRESS: tokens.USDC ?? "",
  };
  await docker(
    "exec", "-w", "/work", ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), box,
    "forge", "script", `script/${script}.s.sol`, "--rpc-url", `http://127.0.0.1:${port}`, "--broadcast", "--slow",
  );
  const { transactions } = JSON.parse(
    await docker("exec", box, "cat", `/work/broadcast/${script}.s.sol/${network.chainId}/run-latest.json`),
  ) as { transactions: { transactionType: string; contractName: string; contractAddress: Address }[] };
  const created = (name: string) => {
    const tx = transactions.find((t) => t.transactionType === "CREATE" && t.contractName === name);
    if (!tx) throw new Error(`${script} did not deploy ${name}`);
    return tx.contractAddress;
  };
  const vault = created("PaymentVault");
  const manager = created("SubscriptionManager");
  if (!tokens.USDC) tokens.USDC = created("MockUSDC");

  const admin = parseAbi(["function acceptOwnership()", "function setAcceptedToken(address,bool)", "function keeper() view returns (address)", "function setKeeper(address)"]);
  for (const contract of [vault, manager]) {
    await write(chain, owner, contract, admin, "acceptOwnership", []);
    for (const token of Object.values(tokens)) {
      await write(chain, owner, contract, admin, "setAcceptedToken", [token, true]);
    }
  }
  // Contracts before version 2 have one role for both; the lab then runs the
  // keeper with the relayer's key, see `hasKeeperRole`.
  if (hasKeeperRole(managerAbi)) {
    const keeper = await chain.readContract({ address: manager, abi: admin, functionName: "keeper" });
    if (keeper !== labAccount("keeper").address) {
      await write(chain, owner, manager, admin, "setKeeper", [labAccount("keeper").address]);
    }
  }
  const state = (await chain.request({ method: "anvil_dumpState" } as never)) as Hex;
  return { deployed: { networkKey, chainId: network.chainId, vault, manager, tokens }, state };
}

export const hasKeeperRole = (managerAbi: Abi) =>
  managerAbi.some((e) => e.type === "function" && e.name === "setKeeper");

const sending = new Map<string, Promise<unknown>>();

/** Sends a transaction, waits for it, and fails when it reverted. */
export async function write(
  chain: ChainClient,
  account: ReturnType<typeof labAccount>,
  address: Address,
  abi: Abi | readonly unknown[],
  functionName: string,
  args: readonly unknown[],
) {
  // One after the other per sender, or two would take the same nonce.
  const key = `${chain.uid} ${account.address}`;
  const sent = (sending.get(key) ?? Promise.resolve()).then(() =>
    chain.writeContract({ account, address, abi: abi as Abi, functionName, args, chain: chain.chain }),
  );
  sending.set(key, sent.catch(() => {}));
  const hash = await sent;
  const receipt = await chain.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
  return receipt;
}
