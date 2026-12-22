# The lab

A whole Paylix on your machine that tests can drive: Postgres with the real
migrations, two local chains with the real contracts and tokens with 6, 8 and
18 decimals, the web app, the indexer and a mail catcher. All keys are fake,
everything listens on 127.0.0.1, and names outside this machine do not resolve in
the web app, the indexer or the test browser.

You need Docker, Node 24 and pnpm 9.15 or later. For the specs with a browser, once:

    pnpm --filter @paylix/e2e exec playwright-core install chromium-headless-shell

On Linux in CI add `--with-deps` to that line.

    pnpm --filter @paylix/e2e lab run             # every spec
    pnpm --filter @paylix/e2e lab run a           # one file, specs/a.spec.ts
    pnpm --filter @paylix/e2e lab run "C1 "       # tests by name; with a file: only there
    pnpm --filter @paylix/e2e lab up              # a Paylix to click around in
    pnpm --filter @paylix/e2e lab down            # stop it, leave nothing behind

The first run builds the app and the contracts into `.lab/`; later runs with the
same sources take that build. `LAB_REF=<commit>` tests the sources of a commit
instead of your working tree. `LAB_WORKERS` is the number of spec files at the
same time (3); each needs about 600 MB of memory.

`lab up` has a test network only. **Never connect a real wallet to it:** the wallet
and the page talk to the public network, not to the chain on your machine.

## Writing a spec

```ts
const lab = await startLab({ name: "mine" });
const shop = await createMerchant(lab);
const buyer = await createBuyer(lab);              // has 1,000 USDC and a wallet
const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
await buyer.pay(checkout);                         // opens, signs, relays
await buyer.completed(checkout);
await shop.receiver.waitFor("payment.confirmed");  // the shop's webhook endpoint
await shop.receiver.close();
await lab.stop();
```

| To | Use |
|---|---|
| move time, everywhere at once | `lab.advance(seconds)`, `lab.now()` |
| wait for the indexer | `lab.indexed(lab.live)` |
| break the RPC | `lab.live.rpc.mode = "down"`, also `hang`, `limit`, `lost` |
| act just before a transaction is sent | `lab.live.rpc.before` |
| stop, kill, restart or double the indexer | `lab.indexer.stop()`, `.kill()`, `lab.startIndexer()`; `lab.indexer` is the one started last |
| run the indexer's tools | `lab.tool("ops", "stuck")` |
| break the shop's endpoint | `shop.receiver.answer = 500`, `"hang"`, `{ redirect }` |
| sign something else than the checkout shows | `buyer.sign(checkout, { amount: 1n })` |
| pay in a real browser | `openBrowser(lab)`, `profile(buyer)`, `checkout(id)` |
| read mails | `lab.mails(address)` |
| look or change behind the scenes | `lab.sql` |

A spec that moves time or breaks something starts a lab of its own. The others
share the one of their file and make their own merchant and buyer. The logs of
the last run are in `.lab/logs/`.
