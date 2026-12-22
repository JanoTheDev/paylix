/** A JSON-RPC server that knows only the receipts it is given. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { encodeAbiParameters, encodeEventTopics, erc20Abi } from "viem";
import { hex } from "./setup";

interface Transfer {
  from: string;
  to: string;
  value: bigint;
  token?: string;
}

export const USDC = "0x00000000000000000000000000000000000000aa";

export async function startRpc() {
  const receipts = new Map<string, unknown>();
  let down = false;
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      if (down) {
        response.writeHead(400).end("{}");
        return;
      }
      const { id, params } = JSON.parse(raw);
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({ jsonrpc: "2.0", id, result: receipts.get(params[0]) ?? null }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => server.close(),
    setDown: (value: boolean) => {
      down = value;
    },
    /** Puts a transaction with these transfers on the chain. */
    mine(transfers: Transfer[], options: { block?: number; reverted?: boolean; hash?: string } = {}) {
      const hash = options.hash ?? hex(32);
      const block = {
        blockHash: hex(32),
        blockNumber: `0x${(options.block ?? 1000).toString(16)}`,
        transactionHash: hash,
        transactionIndex: "0x0",
      };
      receipts.set(hash, {
        ...block,
        status: options.reverted ? "0x0" : "0x1",
        type: "0x2",
        from: hex(20),
        to: USDC,
        contractAddress: null,
        cumulativeGasUsed: "0x1",
        gasUsed: "0x1",
        effectiveGasPrice: "0x1",
        logsBloom: `0x${"0".repeat(512)}`,
        logs: transfers.map((transfer, index) => ({
          ...block,
          address: transfer.token ?? USDC,
          topics: encodeEventTopics({
            abi: erc20Abi,
            eventName: "Transfer",
            args: {
              from: transfer.from as `0x${string}`,
              to: transfer.to as `0x${string}`,
            },
          }),
          data: encodeAbiParameters([{ type: "uint256" }], [transfer.value]),
          logIndex: `0x${(index + 3).toString(16)}`,
          removed: false,
        })),
      });
      return hash;
    },
  };
}
