/** The relay test's node with a contract that knows subscriptions and ends them. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  keccak256,
  parseTransaction,
  type TransactionSerialized,
  toFunctionSelector,
} from "viem";
import { SUBSCRIPTION_MANAGER_ABI } from "@/lib/contracts";
import { startNode } from "./relay-node";

const ACTIVE = 1;
const PAST_DUE = 2;
const CANCELLED = 3;
const ZERO32 = `0x${"0".repeat(64)}` as const;

export async function startSubscriptionChain() {
  const node = await startNode();
  const subs = new Map<string, { subscriber: Hex; next: Date; status: number; amount: bigint }>();
  const chain = {
    node,
    url: "",
    subs,
    /** What happens to the next cancels. */
    cancels: "land" as "land" | "revert" | "wait" | "limit",
    /** One of the first contracts: no FLOW_EIP2612, and its states count from 0. */
    first: false,
    /** Runs while a cancel is on its way. */
    meanwhile: null as null | (() => Promise<void>),
    /** Cancels that were sent. */
    sent: 0,
    add(id: string, sub: { subscriber: string; next?: Date; status?: number; amount?: bigint }) {
      subs.set(id, {
        subscriber: sub.subscriber as Hex,
        next: sub.next ?? new Date(Date.now() + 86_400_000),
        status: sub.status ?? ACTIVE,
        amount: sub.amount ?? 10_000_000n,
      });
    },
    reset() {
      node.reset();
      Object.assign(chain, { cancels: "land", first: false, meanwhile: null, sent: 0 });
    },
    close: () => {
      server.close();
      node.close();
    },
  };

  /** The reason the contract would give, or null. */
  function refusal(data: Hex): string | null {
    const { functionName, args } = decodeFunctionData({ abi: SUBSCRIPTION_MANAGER_ABI, data });
    if (functionName !== "cancelSubscriptionByRelayerForSubscriber") return null;
    if (chain.cancels === "limit") return "Relayer cancel limit";
    const sub = subs.get(String(args[0]));
    if (!sub || sub.status === CANCELLED) return "Already inactive";
    return sub.subscriber.toLowerCase() === args[1].toLowerCase() ? null : "Not subscriber";
  }

  async function answer(body: { method: string; params: [never] }, raw: string) {
    const [first] = body.params ?? [];
    if (body.method === "eth_call" && !node.down) {
      const { data } = first as { data: Hex };
      if (data.startsWith(toFunctionSelector("function acceptedTokens(address)"))) {
        return { result: `0x${"1".padStart(64, "0")}` };
      }
      if (data.startsWith(toFunctionSelector("function FLOW_EIP2612()"))) {
        return { result: chain.first ? "0x" : `0x${"1".padStart(64, "0")}` };
      }
      if (data.startsWith(toFunctionSelector("function getSubscriptionBackups(uint256)"))) {
        return {
          result: encodeFunctionResult({
            abi: SUBSCRIPTION_MANAGER_ABI,
            functionName: "getSubscriptionBackups",
            result: [],
          }),
        };
      }
      if (data.startsWith(toFunctionSelector("function subscriptions(uint256)"))) {
        const sub = subs.get(String(BigInt(`0x${data.slice(10)}`)));
        const zero = `0x${"0".repeat(40)}` as const;
        return {
          result: encodeFunctionResult({
            abi: SUBSCRIPTION_MANAGER_ABI,
            functionName: "subscriptions",
            result: [
              sub?.subscriber ?? zero,
              zero,
              zero,
              sub?.amount ?? 0n,
              2_592_000n,
              BigInt(Math.floor((sub?.next.getTime() ?? 0) / 1000)),
              ZERO32,
              ZERO32,
              0n,
              sub ? sub.status - (chain.first ? 1 : 0) : 0,
              0n,
            ],
          }),
        };
      }
    }
    if (body.method === "eth_estimateGas" && !node.down) {
      const reason = refusal((first as { data: Hex }).data);
      if (reason) return { error: { code: 3, message: `execution reverted: ${reason}`, data: "0x" } };
    }
    const forwarded = await fetch(node.url, { method: "POST", body: raw });
    const result = await forwarded.json();
    if (body.method === "eth_sendRawTransaction" && result.result) {
      const { data } = parseTransaction(first as TransactionSerialized);
      chain.sent++;
      await chain.meanwhile?.();
      if (chain.cancels === "wait") return result;
      const lands = chain.cancels !== "revert" && refusal(data as Hex) === null;
      if (lands) {
        const { functionName, args } = decodeFunctionData({
          abi: SUBSCRIPTION_MANAGER_ABI,
          data: data as Hex,
        });
        subs.get(String((args as readonly unknown[])[0]))!.status =
          functionName === "holdSubscription" ? PAST_DUE : CANCELLED;
      }
      node.mine(keccak256(first as Hex), lands);
    }
    return result;
  }

  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", async () => {
      try {
        const body = JSON.parse(raw);
        const result = await answer(body, raw);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", ...result, id: body.id }));
      } catch {
        response.destroy();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  chain.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return chain;
}
