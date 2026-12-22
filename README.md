# Paylix

> Open-source crypto payments infrastructure. One-time payments and subscriptions in stablecoins and other tokens, on your own server, straight from the buyer's wallet to yours.

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)

## What is Paylix?

A payment page, a dashboard and an API that you run yourself:

- **Checkout.** The buyer connects a wallet and signs. Paylix sends the payment
  and pays the gas.
- **Subscriptions.** The buyer signs once. Paylix collects every period, tries
  again when a payment fails, and tells you.
- **Nobody holds the money.** A contract moves it from the buyer to you in one
  transaction. The platform fee, 0.5% unless the operator set another, is split
  off in the same step.
- **For developers.** A TypeScript SDK, a JSON API with an OpenAPI file, and signed
  webhooks.
- **For everybody else.** Payment links, invoices with PDF, coupons, refunds, tax
  rates per product, free trials, a customer portal, teams with roles.

The contracts have automatic tests. They have **not** been audited by an outside
company.

## Use it

The [documentation](https://docs.paylix.io) starts with a
[quickstart](https://docs.paylix.io/quickstart): from an empty account to a paid
test order. In short:

```bash
npm install @paylix/sdk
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

Test networks have a test USDC only. Buyers pay with USDC and PYUSD without any
gas. The other tokens need an approval once per wallet, which is a transaction of
the buyer's own.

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

## License

[AGPL-3.0](LICENSE) — Free to use, self-host, modify. If you offer a modified
version as a hosted service, you must open-source your changes.
