/**
 * A chain node that does what a test tells it: take a transaction and stay
 * silent, lose it, refuse it, mine it or revert it. It keeps a mempool with
 * real signed bytes, so nonces and hashes are the real ones.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  decodeFunctionData,
  encodeAbiParameters,
  type Hex,
  keccak256,
  parseTransaction,
  toFunctionSelector,
  type TransactionSerialized,
} from "viem";
import { PAYMENT_VAULT_ABI, SUBSCRIPTION_MANAGER_ABI } from "@/lib/contracts";

/**
 * accept: normal. silent: takes it, then the connection dies. lose: the
 * connection dies and the bytes are gone. broke: the relayer has no gas.
 */
export type SendMode = "accept" | "silent" | "lose" | "broke";

const word = (value: bigint | number) =>
  encodeAbiParameters([{ type: "uint256" }], [BigInt(value)]);
const text = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);
const selector = (signature: string) => toFunctionSelector(`function ${signature}`);

export async function startNode() {
  const node = {
    url: "",
    mode: "accept" as SendMode,
    down: false,
    version: "2",
    fee: 50n,
    gas: 200_000,
    balance: 10n ** 24n,
    allowance: 0n,
    /** Set to refuse the trial run of a payment with this reason. */
    refuse: null as string | null,
    permitValid: true,
    usedNonces: new Set<string>(),
    /** Used by another program, which the pending count does not show yet. */
    takenNonces: new Set<number>(),
    sent: new Map<Hex, { raw: Hex; nonce: number }>(),
    receipts: new Map<Hex, boolean>(),
    /** Transactions mined from the relayer, whoever sent them. */
    mined: 0,
    block: 100,
    time: Math.floor(Date.now() / 1000),
    attempts: 0,
    mine(hash: Hex, success = true) {
      node.receipts.set(hash, success);
      node.mined++;
    },
    reset() {
      Object.assign(node, {
        mode: "accept",
        down: false,
        version: "2",
        fee: 50n,
        gas: 200_000,
        balance: 10n ** 24n,
        allowance: 0n,
        refuse: null,
        permitValid: true,
        attempts: 0,
        time: Math.floor(Date.now() / 1000),
      });
    },
    /** What the contract was told, decoded. */
    call(hash: Hex) {
      const { data } = parseTransaction(node.sent.get(hash)!.raw as TransactionSerialized);
      try {
        return decodeFunctionData({ abi: PAYMENT_VAULT_ABI, data: data! });
      } catch {
        return decodeFunctionData({ abi: SUBSCRIPTION_MANAGER_ABI, data: data! });
      }
    },
    close: () => server.close(),
  };

  const refusal = (message: string) => ({ error: { code: 3, message, data: "0x" } });
  const pending = () => {
    let count = node.mined;
    const nonces = new Set([...node.sent.values()].map((tx) => tx.nonce));
    while (nonces.has(count)) count++;
    return count;
  };

  function call(data: Hex): object {
    switch (data.slice(0, 10)) {
      case selector("version() returns (string)"):
        return node.version ? { result: text(node.version) } : refusal("execution reverted");
      case selector("platformFee() returns (uint256)"):
        return { result: word(node.fee) };
      case selector("balanceOf(address)"):
        return { result: word(node.balance) };
      case selector("allowance(address,address)"):
        return { result: word(node.allowance) };
      case selector("intentNonceUsed(address,uint256)"):
        return { result: word(node.usedNonces.has(data.slice(10)) ? 1 : 0) };
      case selector("permit(address,address,uint256,uint256,uint8,bytes32,bytes32)"):
        return node.permitValid ? { result: "0x" } : refusal("execution reverted: bad permit");
      default:
        return node.refuse ? refusal(`execution reverted: ${node.refuse}`) : { result: "0x" };
    }
  }

  function handle(method: string, params: never[]): object | null {
    const [first, second] = params as unknown as [never, string];
    switch (method) {
      case "eth_chainId":
        return { result: "0x14a34" };
      case "eth_call":
        return call((first as { data: Hex }).data);
      case "eth_estimateGas":
        return node.refuse
          ? refusal(`execution reverted: ${node.refuse}`)
          : { result: `0x${node.gas.toString(16)}` };
      case "eth_getTransactionCount":
        return { result: `0x${(second === "pending" ? pending() : node.mined).toString(16)}` };
      case "eth_maxPriorityFeePerGas":
      case "eth_gasPrice":
        return { result: "0x3b9aca00" };
      case "eth_getBlockByNumber":
        return {
          result: {
            number: `0x${node.block.toString(16)}`,
            timestamp: `0x${node.time.toString(16)}`,
            baseFeePerGas: "0x3b9aca00",
            transactions: [],
          },
        };
      case "eth_getTransactionByHash":
        return { result: node.sent.has(first) ? { hash: first, nonce: "0x0", value: "0x0" } : null };
      case "eth_getTransactionReceipt": {
        const success = node.receipts.get(first);
        return {
          result:
            success === undefined
              ? null
              : { transactionHash: first, status: success ? "0x1" : "0x0", blockNumber: "0x64", logs: [] },
        };
      }
      case "eth_sendRawTransaction": {
        node.attempts++;
        const raw = first as Hex;
        const hash = keccak256(raw);
        const nonce = parseTransaction(raw as TransactionSerialized).nonce ?? 0;
        if (node.mode === "broke") {
          return { error: { code: -32000, message: "insufficient funds for gas * price + value" } };
        }
        if (node.mode === "lose") return null;
        if (node.sent.has(hash)) return { error: { code: -32000, message: "already known" } };
        if (nonce < node.mined || node.takenNonces.has(nonce) || [...node.sent.values()].some((tx) => tx.nonce === nonce)) {
          return { error: { code: -32000, message: "nonce too low" } };
        }
        node.sent.set(hash, { raw, nonce });
        return node.mode === "silent" ? null : { result: hash };
      }
      default:
        return { error: { code: -32601, message: `no ${method}` } };
    }
  }

  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const { id, method, params } = JSON.parse(raw);
      const answer = node.down ? null : handle(method, params ?? []);
      if (!answer) {
        request.socket.destroy();
        return;
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  node.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/secret-rpc-key`;
  return node;
}
