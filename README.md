# Paylix

> Open-source crypto payments infrastructure. One-time payments and subscriptions in stablecoins and other tokens, on your own server, straight from the buyer's wallet to yours.

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)

## What is Paylix?

A payment page, a dashboard and an API that you run yourself:

- **Checkout.** The buyer connects a wallet and signs. Paylix sends the payment
  and pays the gas.
- **Subscriptions.** The buyer signs once. Paylix collects every period, weekly to
  yearly, tries again when a payment fails, and tells you. With free trials, plan
  changes, pausing, gifts and backup wallets.
- **Nobody holds the money.** A contract moves it from the buyer to you in one
  transaction. The platform fee, 0.5% unless the operator set another, is split
  off in the same step.
- **For developers.** A TypeScript SDK, a JSON API with an OpenAPI file, and signed
  webhooks.
- **For everybody else.** Payment links, payment requests (send somebody a bill),
  invoices with PDF, coupons, refunds and tax rates per product.
- **For your customers.** A portal where they see their payments, change, pause or
  cancel a plan, fix a failed payment and ask for a refund.
- **For your team.** Roles, two-step login, analytics, CSV export, an audit log and a
  blocklist.

**Where it stands:** Paylix is not released, and no release is planned for now. You can
run the code yourself and try it on a test network. The contracts have automatic tests,
but **no outside company has audited them**. What may come one day is in the
[roadmap](#roadmap).

## Use it

You need a running Paylix first: see [Run it yourself](#run-it-yourself). The
documentation comes with it. `pnpm dev` opens it on <http://localhost:3001>, and its
quickstart goes from an empty account to a paid test order.

The SDK is not on npm. Build it from this repository, then install the file in
your own project:

```bash
cd packages/sdk && pnpm pack          # makes paylix-sdk-0.2.0.tgz
npm install /path/to/paylix-sdk-0.2.0.tgz   # in your project
```

```ts
import { Paylix } from "@paylix/sdk";

const paylix = new Paylix({
  apiKey: process.env.PAYLIX_SECRET_KEY!, // sk_test_..., only on your server
  backendUrl: process.env.PAYLIX_URL!, // the address of your Paylix
});

const { checkoutUrl } = await paylix.createCheckout({
  productId: "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03", // from the dashboard
  customerId: user.id, // from your session
  successUrl: "https://shop.example.com/thanks",
  cancelUrl: "https://shop.example.com/cart",
});
// Send the buyer to checkoutUrl.
```

## Chains and tokens

One server works with one network: a test network or a real one. The operator
deploys the contracts there.

| Chain | Test network | Tokens |
|---|---|---|
| Ethereum | Sepolia | USDC, USDT, DAI (one-time only), WETH, WBTC, PYUSD |
| Base | Base Sepolia | USDC, DAI, WETH |
| Arbitrum One | Arbitrum Sepolia | USDC, USDT, DAI, WETH, WBTC |
| Optimism | OP Sepolia | USDC, USDT, DAI, WETH, WBTC |
| Polygon PoS | Polygon Amoy | USDC, USDT, DAI, WETH, WBTC |
| BNB Chain | BNB Testnet | USDT, DAI, WETH |
| Avalanche C-Chain | Avalanche Fuji | USDC, USDT, DAI, WETH, WBTC |

Test networks have a test USDC only. Buyers pay with USDC, PYUSD, and DAI on Ethereum
without any gas. The other tokens need an approval once per wallet, which is a
transaction of the buyer's own. Free trials and plan changes work with USDC and PYUSD
only.

**Not available yet:** Solana, Bitcoin and Litecoin. There is early code for them in
this repository, but no server can take payments with it.

## How it stays safe

The buyer signs two messages. One lets the contract take the money: the amount of this
checkout, or for a subscription enough for a thousand periods. The other names the
seller, the token, the amount and the order, and the contract takes no more than that. The
contract checks both before it moves anything, so a stolen relayer key cannot send
the money elsewhere. Report a hole in private: see [SECURITY.md](SECURITY.md).

## Run it yourself

You need Node.js 24, pnpm 9.15.4 (`corepack enable pnpm`), Docker, and
[Foundry](https://getfoundry.sh) to deploy the contracts. On Windows, Foundry runs in
WSL.

```bash
git clone https://github.com/JanoTheDev/paylix.git
cd paylix
pnpm install
cp .env.example .env                  # fill it in: see SELFHOST.md
docker compose -f docker-compose.dev.yml up -d --wait   # only the database
pnpm --filter @paylix/db db:migrate
pnpm dev                              # dashboard on :3000, docs on :3001, indexer
```

[SELFHOST.md](SELFHOST.md) has the rest: deploying the contracts, all settings,
running it in Docker, and what to do before real money.

## The repository

```
apps/
  web/            dashboard, checkout, customer portal and API (Next.js)
  docs/           documentation site (Next.js)
packages/
  sdk/            @paylix/sdk
  contracts/      PaymentVault, SubscriptionManager and a test USDC (Solidity)
  indexer/        books payments, charges subscriptions, sends webhooks and mail
  db/             database schema and migrations (Drizzle)
  mailer/         mail templates and sending
  config/         networks, tokens and the list of events and error codes
  e2e/            a whole Paylix on your machine for tests
```

Folders for Solana, Bitcoin and Litecoin hold unfinished work.

## Tests

```bash
pnpm --filter @paylix/sdk test        # one package
pnpm test                             # all of them; needs forge on your PATH
```

On Windows, run the contract tests in WSL, in `packages/contracts`:
`~/.foundry/bin/forge test`. [`packages/e2e`](packages/e2e/README.md) starts local
chains, the web app and the indexer, and pays in them.

To help, read [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

Things we may work on, not promises. Other projects come first at the moment, so there
are no dates.

**Needed before a release**

- An audit of the contracts by an outside company
- `@paylix/sdk` on npm
- The documentation on a public address

**Ideas**

- Billing by usage, next to fixed prices
- A checkout that opens in a pop-up on your own site
- One price in dollars that the buyer can pay in any accepted token
- Free trials and plan changes with USDT, DAI, WETH and WBTC
- Subscriptions in DAI on Ethereum, and USDC on BNB Chain
- Checking EU VAT numbers with the EU's own service
- Solana, then Bitcoin and Litecoin

Missing something? Open an [issue](https://github.com/JanoTheDev/paylix/issues).

## License

[AGPL-3.0](LICENSE) — Free to use, self-host, modify. If you offer a modified
version as a hosted service, you must open-source your changes.
