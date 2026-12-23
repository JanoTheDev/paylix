/**
 * A buyer in a real browser. The page gets a wallet that signs with a lab key,
 * and everything it asks of the internet is answered here: chain calls go to
 * the lab's chain, the rest is refused.
 */
import fs from "node:fs";
import path from "node:path";
import { onTestFailed } from "vitest";
import { type Browser, type BrowserContextOptions, chromium, type Page } from "playwright-core";
import { APP_PORT, APP_URL, LAB_DIR } from "./snapshot";
import type { Buyer } from "./buyer";
import type { Lab } from "./lab";

export type Wallet = {
  /** Throw to refuse a request, as a buyer who presses Reject does. */
  onRequest: ((method: string, params: unknown[]) => void | Promise<void>) | null;
  /** Has the buyer let this site see the wallet? Then the page connects by itself. */
  connected: boolean;
  /** Hex chain id the wallet is on. */
  chainId: string;
  /** Methods the page asked for, oldest first. */
  asked: string[];
};

export const rejected = () => Object.assign(new Error("User rejected the request."), { code: 4001 });

const walletScript = () => {
  const w = window as any;
  const listeners: Record<string, ((v: unknown) => void)[]> = {};
  w.labWalletEmit = (event: string, value: unknown) => {
    for (const f of listeners[event] ?? []) f(value);
  };
  const provider = {
    isMetaMask: false,
    async request({ method, params }: { method: string; params?: unknown[] }) {
      const answer = await w.labWallet(method, params ?? []);
      if (answer.error) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
      return answer.result;
    },
    on: (event: string, f: (v: unknown) => void) => {
      listeners[event] = [...(listeners[event] ?? []), f];
      return provider;
    },
    removeListener: (event: string, f: unknown) => {
      listeners[event] = (listeners[event] ?? []).filter((g) => g !== f);
      return provider;
    },
  };
  const info = {
    uuid: "9d1b3a5e-0000-4000-8000-000000000001", name: "Lab Wallet", rdns: "test.paylix.lab",
    icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
  };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
};

export type LabBrowser = Awaited<ReturnType<typeof openBrowser>>;

export async function openBrowser(lab: Lab) {
  const browser: Browser = await chromium.launch({
    executablePath: process.env.LAB_BROWSER,
    // The app believes it lives at APP_URL; send that to this lab's port. No other
    // name exists: `context.route` below does not see web sockets.
    args: [`--host-resolver-rules=MAP localhost:${APP_PORT} 127.0.0.1:${new URL(lab.url).port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`],
  });
  return {
    browser,
    close: () => browser.close(),

    /** A fresh browser profile with the buyer's wallet in it. */
    async profile(buyer: Buyer, options: BrowserContextOptions = {}) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
      const wallet: Wallet = { onRequest: null, connected: true, chainId: `0x${lab.live.chainId.toString(16)}`, asked: [] };
      const errors: string[] = [];
      const lost: string[] = [];
      const chainRpc = (body: string) =>
        fetch(lab.live.rpc.url, { method: "POST", headers: { "content-type": "application/json" }, body }).then((r) => r.text());

      const answer = async (method: string, params: unknown[]) => {
        switch (method) {
          case "eth_requestAccounts":
            wallet.connected = true;
            return [buyer.address];
          case "eth_accounts":
            return wallet.connected ? [buyer.address] : [];
          case "eth_chainId":
            return wallet.chainId;
          case "wallet_requestPermissions":
          case "wallet_getPermissions":
            return [{ parentCapability: "eth_accounts" }];
          case "wallet_switchEthereumChain": {
            wallet.chainId = (params[0] as { chainId: string }).chainId;
            for (const p of context.pages()) {
              await p.evaluate((id) => (window as any).labWalletEmit("chainChanged", id), wallet.chainId);
            }
            return null;
          }
          case "eth_signTypedData_v4": {
            const { domain, types, primaryType, message } = JSON.parse(params[1] as string);
            const { EIP712Domain: _, ...rest } = types;
            // A real wallet refuses a message for another chain than it is on.
            if (domain.chainId !== undefined && Number(domain.chainId) !== Number(wallet.chainId)) {
              throw new Error("Provided chainId does not match the active chain");
            }
            return buyer.account.signTypedData({ domain, types: rest, primaryType, message });
          }
          case "personal_sign":
            return buyer.account.signMessage({ message: { raw: params[0] as `0x${string}` } });
          case "eth_sendTransaction": {
            const { to, data, value } = params[0] as { to: `0x${string}`; data?: `0x${string}`; value?: `0x${string}` };
            return lab.live.client.sendTransaction({
              account: buyer.account, chain: lab.live.client.chain, to, data, value: value ? BigInt(value) : undefined,
            });
          }
          default: {
            const { result, error } = JSON.parse(await chainRpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })));
            if (error) throw Object.assign(new Error(error.message), { code: error.code });
            return result;
          }
        }
      };
      await context.exposeFunction("labWallet", async (method: string, params: unknown[]) => {
        wallet.asked.push(method);
        try {
          await wallet.onRequest?.(method, params);
          return { result: (await answer(method, params)) ?? null };
        } catch (err) {
          return { error: { message: (err as Error).message, code: (err as { code?: number }).code ?? -32000 } };
        }
      });
      // esbuild wraps functions in a helper of its own that the page does not have.
      await context.addInitScript("globalThis.__name = (f) => f");
      await context.addInitScript(walletScript);
      // The browser's clock stays with the lab's.
      const shift = lab.now().getTime() - Date.now();
      if (shift > 1000) await context.clock.install({ time: lab.now() });

      await context.route((url) => url.origin !== APP_URL && !url.protocol.startsWith("data") && !url.protocol.startsWith("blob"), async (route) => {
        const body = route.request().postData();
        if (body?.includes('"jsonrpc"') && /"method":"(eth|net|web3)_/.test(body)) {
          try {
            return await route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: await chainRpc(body) });
          } catch {
            // The chain is down: refuse below.
          }
        }
        if (route.request().method() === "OPTIONS") {
          return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
        }
        return route.abort();
      });

      const watch = (page: Page) => {
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("requestfailed", (r) => {
          if (r.url().startsWith(APP_URL)) lost.push(`${r.failure()?.errorText} ${r.url().split("?")[0]}`);
        });
        page.on("console", (m) => {
          // Refused outside addresses are the lab's doing.
          if (m.type() === "error" && !/Failed to load resource|ERR_FAILED|net::/.test(m.text())) errors.push(m.text());
        });
      };
      context.on("page", watch);
      onTestFailed(async ({ task }) => {
        for (const [i, page] of context.pages().entries()) {
          const file = path.join(LAB_DIR, "logs", `${task.name.replace(/\W+/g, "-").slice(0, 60)}-${i}`);
          await page.screenshot({ path: `${file}.png` }).catch(() => {});
          const text = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
          fs.writeFileSync(`${file}.txt`, [page.url().split("?")[0], text, ...errors, ...lost].join("\n"));
        }
      });

      return {
        context,
        wallet,
        /** Errors in the console, so tests can insist on none. */
        errors,
        async checkout(checkoutId: string): Promise<Page> {
          const page = await context.newPage();
          const [{ client_secret }] = await lab.sql`SELECT client_secret FROM checkout_sessions WHERE id = ${checkoutId}`;
          await page.goto(`${APP_URL}/checkout/${checkoutId}?key=${client_secret}`);
          return page;
        },
      };
    },
  };
}
