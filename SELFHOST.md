# Self-hosting Paylix

How to run your own Paylix, from an empty server to real payments, and how to keep
it running. [README.md](README.md) says what Paylix is.

It consists of four containers and two contracts:

| Part | What it does |
|---|---|
| `web` | Dashboard, checkout, customer portal and API. Its relayer wallet pays the gas for buyers. |
| `indexer` | Watches the network, books payments, charges subscriptions, sends webhooks and mail. Must always run. |
| `postgres` | All data. Not reachable from outside. |
| `migrate` | Brings the database up to date at every start, then exits. |
| `PaymentVault`, `SubscriptionManager` | The contracts that move the money. You deploy them once per network. |

**One server works with one network**, a test network or a live one. For both, run two
servers, each with its own folder, `.env`, database and wallets. Start with a test
network: everything is the same, and nothing costs money.

Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Chain and Avalanche work. Solana,
Bitcoin and Litecoin are **not available yet**: there is early code for them in this
repository, but no server can take payments with it.

The [license](LICENSE) is AGPL-3.0: if you change Paylix and offer it to others as a
service, you must publish your changes.

## What you need

- A machine with 4 GB of memory, a current Docker with Compose, and git. The
  build loads packages from npm and two fonts from Google.
- [Foundry](https://getfoundry.sh) to deploy the contracts, on this or any other
  machine. On Windows it runs in WSL.
- An RPC address for your network, for example from Alchemy. The free plan is enough
  to test; for real payments take a paid one.
- A WalletConnect project id, free at <https://dashboard.reown.com>.
- Three new wallets: deployer, relayer and keeper. `cast wallet new` makes one.
- For real payments also a domain, a mail account that can send, and a multisig such
  as a [Safe](https://app.safe.global).

## Step 1: get the code

```bash
git clone https://github.com/JanoTheDev/paylix.git
cd paylix
```

One Paylix per machine. Docker names containers and data after the folder, so a second
copy in another folder called `paylix` would work on the data of the first.

## Step 2: settings

```bash
cp .env.example .env
chmod 600 .env
```

Fill in these. The file explains every other setting.

| Setting | Value |
|---|---|
| `DB_PASSWORD` | `openssl rand -hex 24` |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL`, `PUBLIC_APP_URL` | The public address, `https://pay.example.com`. To try it on your own machine leave `http://localhost:3000`. |
| `NEXT_PUBLIC_NETWORK` | The network key, for example `base-sepolia` |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | Your project id |
| `BASE_SEPOLIA_RPC_URL` | Your RPC address. The name starts with the network key. |
| `RELAYER_PRIVATE_KEY`, `KEEPER_PRIVATE_KEY` | The keys of these two wallets |

Leave `DATABASE_URL` empty: the containers find their database by themselves. Set it
only to use a Postgres of your own, version 15 or newer.

What each wallet is for, with contracts of version 2, which step 3 deploys. Older ones
protect less, see [Replace the contracts](#replace-the-contracts).

| Wallet | Does | If its key is stolen |
|---|---|---|
| Deployer | Creates the contracts and owns them until you hand them over. Never on the server. | The thief can send all platform fees to themselves, raise the fee for new orders up to the contract's limit, pause payments, name another relayer and keeper, cancel subscriptions, and give the contracts away. They cannot take a buyer's or merchant's money. |
| Relayer | Sends what buyers signed, starts and cancels subscriptions. | It cannot redirect a payment. It can cancel subscriptions, up to a daily limit, and spend its gas. |
| Keeper | Charges subscriptions that are due. | It can charge what is due, and spend its gas. |

If a key is stolen, the owner of the contracts acts on both of them: `setRelayer` or, on
the `SubscriptionManager`, `setKeeper` with the address of a new wallet, then the new key
in `.env`. Until that is done `setGaslessPaused(true)` stops the relayer, and `pause()`
stops everything. If the owner's own key is stolen, only being faster helps: call
`transferOwnership` to a safe wallet, and accept it from there. So use a multisig.

Relayer and keeper may be one wallet, but two are safer. Both hold only gas:

| Network | Deployer | Relayer and keeper, each |
|---|---|---|
| Test networks | free, from a faucet | free, from a faucet |
| Base, Arbitrum, Optimism | about 0.005 ETH | about 0.005 ETH |
| Ethereum | about 0.05 ETH | about 0.1 ETH |
| Polygon | about 5 POL | about 5 POL |
| BNB Chain | about 0.05 BNB | about 0.05 BNB |
| Avalanche | about 1 AVAX | about 1 AVAX |

## Step 3: deploy the contracts

Create a second file, `.env.deploy`, beside `.env`, and `chmod 600` it. No container
reads it, and git ignores it. Delete the deployer's key from it when you are done.

```bash
RPC_URL=https://...
DEPLOYER_PRIVATE_KEY=0x...
# Gets the platform fee of 0.5%. For real money a multisig.
PLATFORM_WALLET=0x...
# Addresses, not keys: cast wallet address <private key>
RELAYER_ADDRESS=0x...
KEEPER_ADDRESS=0x...
# More tokens to accept, with commas. Optional.
ACCEPTED_TOKENS=
# Live networks only: the network's own USDC, listed in
# packages/config/src/networks/, and the multisig that will own the contracts.
USDC_ADDRESS=
MULTISIG_OWNER=
```

On a **test network**, with gas in the deployer's wallet:

```bash
cd packages/contracts
set -a; . ../../.env.deploy; set +a
forge script script/DeployTestnet.s.sol --rpc-url "$RPC_URL" --broadcast --slow
cd ../..
```

On a **live network** run the tests first, and use the other script:

```bash
cd packages/contracts
set -a; . ../../.env.deploy; set +a
forge test --no-match-path 'test/mainnet-fork/*'
forge script script/DeployMainnet.s.sol --rpc-url "$RPC_URL" --broadcast --slow
cd ../..
```

The script prints the addresses. Put them into `.env`:

| Printed | Setting, for Base Sepolia |
|---|---|
| `PaymentVault` | `BASE_SEPOLIA_PAYMENT_VAULT` |
| `SubscriptionManager` | `BASE_SEPOLIA_SUBSCRIPTION_MANAGER` |
| `MockUSDC`, test networks only | `NEXT_PUBLIC_MOCK_USDC_ADDRESS` |

The test USDC has another name on other test networks:
`NEXT_PUBLIC_ETHEREUM_SEPOLIA_MOCK_USDC_ADDRESS`, `..._ARBITRUM_SEPOLIA_...`,
`..._OP_SEPOLIA_...`, `..._POLYGON_AMOY_...`, `..._BNB_TESTNET_...` and, for Avalanche,
`NEXT_PUBLIC_FUJI_MOCK_USDC_ADDRESS`. `.env.example` lists them all.

For the test faucet in the dashboard also set `MOCK_USDC_MINTER_PRIVATE_KEY` to the
deployer's key. Only on a test server.

### Live networks: hand the contracts over

The deployer stays the owner until the multisig accepts. From the multisig, call
`acceptOwnership()` on **both** contracts, two transactions. Then check:

```bash
cast call <PaymentVault> "owner()(address)" --rpc-url "$RPC_URL"
cast call <SubscriptionManager> "owner()(address)" --rpc-url "$RPC_URL"
```

Both must answer the multisig. Only then put the deployer's key away.

## Step 4: start

```bash
docker compose up -d --build
```

The first build takes some minutes. Then:

```bash
docker compose ps                              # web and indexer: healthy
curl http://127.0.0.1:3000/api/health          # {"status":"ok", ...}
```

`/api/health` needs up to a minute until the indexer has read the network. If something
stays `failing`, `docker compose logs indexer web` says why.

The settings that start with `NEXT_PUBLIC_` are compiled into the app. After you change
one, and after a change of the network above all, run the same command again, with
`--build`. For all other settings `docker compose up -d` is enough.

## Step 5: HTTPS

The web app listens only on this machine, on port 3000. A proxy with a certificate
stands in front of it. With [Caddy](https://caddyserver.com) this is the whole
`Caddyfile`:

```
pay.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

You cannot sign in over plain http, except on `localhost`.

The app takes a visitor's address from the header `X-Forwarded-For`, for its rate
limits. `TRUSTED_PROXY_HOPS=1` in `.env` is right for this one proxy.

With a CDN in front of it three things belong together, or visitors share one limit or
can pick their own address:

- `TRUSTED_PROXY_HOPS=2`
- Caddy must believe the CDN, and only the CDN. At the top of the `Caddyfile`, with the
  address ranges your CDN publishes:

  ```
  {
  	servers {
  		trusted_proxies static 192.0.2.0/24 198.51.100.0/24
  	}
  }
  ```
- A firewall that lets only the CDN reach ports 80 and 443 of this machine.

## Step 6: the first account and a test payment

1. Open the address and register. To keep others out, set `DISABLE_SIGNUP=true` in
   `.env` and run `docker compose up -d`: from then on only invited people can register.
2. **Settings, Payments**: set the wallet that gets the money.
3. **Products**: create one with a price in USDC, and make a checkout link for it.
4. On a test server, get test USDC for the buyer's wallet. The faucet gives 1,000 a
   day; see the [quickstart](https://docs.paylix.io/quickstart). Or mint it yourself,
   here 1,000 USDC, with the deployer's key:

   ```bash
   cast send <MockUSDC> "mint(address,uint256)" 0xYourBuyerWallet 1000000000 \
     --rpc-url "$RPC_URL" --private-key "$DEPLOYER_PRIVATE_KEY"
   ```
5. Open the checkout link with that wallet and pay. The payment shows up under
   **Payments** once the network has confirmed it, on Base after about 20 seconds.

## Step 7: before real money

- [ ] New wallets for every role, none of them from testing
- [ ] The multisig owns both contracts (step 3), and gets the platform fee
- [ ] The deployer's key is nowhere on the server
- [ ] `DISABLE_SIGNUP=true`, unless strangers are meant to open shops here: you pay the gas
      for all of them, up to `RELAYER_DAILY_LIMIT_PER_TEAM` transactions a day each
- [ ] The test server is another machine
- [ ] The contracts are [verified](https://getfoundry.sh/forge/deploying/) on the block explorer
- [ ] Mail works (`MAIL_DRIVER` and its settings), and `OPERATOR_EMAIL` is somebody who reads it
- [ ] An uptime monitor watches `/api/health`
- [ ] A backup runs every day, and you have restored one
- [ ] You know how to stop everything: `pause()` on both contracts, from the multisig
- [ ] You paid, refunded, subscribed and cancelled once, with a small amount

The contracts have automatic tests, but **no outside company has audited them**. Start
with small amounts.

## Watch it

- **`GET /api/health`** answers 200 when all is well, and 503 when the database, the
  indexer or the network is not. It says which one, and nothing else, so it can be
  public. A stopped indexer shows after two minutes.
- **`OPERATOR_EMAIL`** gets a mail when a wallet runs out of gas, or charges, webhooks
  or trials fail in numbers. The same lines are in `docker compose logs indexer`.
- Payments that found no order, and blocks that were never read:

  ```bash
  docker compose run --rm indexer node --import tsx src/ops.ts stuck
  ```

  It prints the commands that repair what it finds (`rescan`, `requeue`).
- Someone cannot sign in, and there is no mail server: make a link for a new password.
  `--without-two-step` also switches their second step off.

  ```bash
  docker compose run --rm migrate node scripts/reset-link.mjs somebody@example.com
  ```

## Back up

The database holds what no blockchain can give back: customers, invoices, keys, and the
signatures of running trials. `docker compose down -v` deletes it.

```bash
umask 077      # what this shell writes from here on, only you can read
docker compose exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > paylix.dump
mkdir -p uploads
docker compose cp web:/app/apps/web/public/uploads/. ./uploads
```

Do this every day, and keep copies on another machine, together with `.env`: without
the same `BETTER_AUTH_SECRET` people are signed out, links in old mails stop working, and
whoever uses two-step login cannot get in: their second step is encrypted with it. Then
`reset-link.mjs --without-two-step` (see [Watch it](#watch-it)) lets them in one by one.
The files hold personal data and keys, so keep them as safe as the server.

### Restore

Into this server or a new one, with the same version of the code and the old `.env`.
**This replaces everything in the database.**

```bash
docker compose up -d --wait postgres
docker compose stop web indexer
docker compose exec -T postgres sh -c 'dropdb --if-exists --force -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T postgres sh -c 'pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < paylix.dump
docker compose up -d --build
docker compose cp ./uploads/. web:/app/apps/web/public/uploads
docker compose exec -u root web chown -R node:node /app/apps/web/public/uploads
```

The indexer then reads the network from where the backup ends, so payments made since
come back by themselves. Accounts, products and orders made since do not. Compare the
subscriptions with the network afterwards, as in the next section.

## Upgrade

Two things to know before you start, if your server is from before December 2026:

- **With contracts of version 1 the new version refuses every checkout.** Subscriptions go
  on. `cast call <PaymentVault> "version()(string)" --rpc-url "$RPC_URL"` answers `"2"`,
  or fails on an older one. Then do steps 1 to 4 of
  [Replace the contracts](#replace-the-contracts) **after `git pull` and before
  `docker compose build`**: only the new code has the new contracts. The running server
  does not change by a pull.
- Do what [Once](#once-for-a-server-from-before-december-2026) says, at the places it names.

```bash
git pull
docker compose build
docker compose stop web indexer
```

Back up now, as above; it works with `web` stopped. Then:

```bash
docker compose up -d
docker compose logs migrate
```

Read what `migrate` printed. A line with **WARNING** is about your data and says what to
look at. If `migrate` fails, nothing was changed and the new version does not start.

Look at `git diff HEAD@{1} .env.example` for new settings. Then compare every
subscription with the network. The first command only shows what is wrong, the second
corrects it. It never charges anybody; missed periods are waived.

```bash
docker compose run --rm indexer node --import tsx src/repair-subscriptions.ts
docker compose run --rm indexer node --import tsx src/repair-subscriptions.ts --apply
```

### Once, for a server from before December 2026

**After `git pull`, before `docker compose build`,** in the old `.env`:

- If `DATABASE_URL` points to `127.0.0.1`, `localhost` or `postgres`, make it empty.
- If `DB_PASSWORD` is not set, the password is `paylix_dev`. Write that down there for now.
- Move `DEPLOYER_PRIVATE_KEY` and everything that starts with `TESTNET_` or `MAINNET_`
  out of it. Nothing reads them there.
- Delete `MAX_BACKFILL_BLOCKS` and `KEEPER_INTERVAL_MINUTES`, which do nothing now, and
  `INDEXER_CONFIRMATIONS` and `RPC_POLL_INTERVAL_MS`: each network has its own values.

**The backup** is the only copy of the logos: they were inside the old container, and the
next `up` replaces it. If the line with `uploads` says that there is no such folder, nobody
has uploaded one. After `docker compose up -d` put them back:

```bash
docker compose cp ./uploads/. web:/app/apps/web/public/uploads
docker compose exec -u root web chown -R node:node /app/apps/web/public/uploads
```

**If `migrate` stops** with `type "billing_interval" already exists`, the database was made
with `db:push`, as older guides said. Mark the old state as done:

```bash
docker compose run --rm migrate node scripts/baseline-stamp.mjs --dry-run
docker compose run --rm migrate node scripts/baseline-stamp.mjs
docker compose up -d
```

If it refuses, it says what is missing and has changed nothing.

**When it runs, change the passwords.** The old `docker-compose.yml` opened Postgres to
the internet, with the password `paylix_dev` unless you had set another. Set a new one in
the database, then the same in `.env`, and run `docker compose up -d`:

```bash
docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB" -c "\password"'
```

If yours was reachable, treat the data as seen: change the API keys and the webhook
secrets, and check every payout wallet. Change `BETTER_AUTH_SECRET` too. That signs
everybody out, and people with two-step login need a link from
`reset-link.mjs --without-two-step` afterwards.

## Replace the contracts

This version of Paylix needs contracts whose `version()` is `"2"`. With older ones
checkouts are refused, but subscriptions go on. Contracts cannot be changed and
subscriptions cannot be moved, so the old `SubscriptionManager` keeps charging until its
last subscriber is gone. In this order:

1. **Decide on the wallets first.** Contracts of version 1 know no keeper: only their
   relayer can renew. As long as one of them has subscribers, relayer and keeper must both
   be that old wallet. So deploy with its address as `RELAYER_ADDRESS` and
   `KEEPER_ADDRESS`, and use its key for `RELAYER_PRIVATE_KEY` and `KEEPER_PRIVATE_KEY`.
   With other addresses the new contracts accept neither key, and nothing is charged.
2. `git pull`, if you have not: older code deploys the older contracts. Then deploy new
   ones as in step 3, up to `acceptOwnership()`. `version()` of both must answer `"2"`.
3. Wait until open checkouts have expired and trials have started to pay: they were
   signed for the old contracts.
4. In `.env`, set the new addresses, and add the old ones to the retired contracts.
   **Without the third line nobody renews the existing subscriptions.**

   ```bash
   BASE_SUBSCRIPTION_MANAGER=0xNew...
   BASE_PAYMENT_VAULT=0xNew...
   BASE_RETIRED_SUBSCRIPTION_MANAGERS=0xOld...
   BASE_RETIRED_PAYMENT_VAULTS=0xOld...
   ```
5. `docker compose up -d --build`, then check `/api/health`.
6. **Close the old contracts to new orders**, from their owner: `setGaslessPaused(true)` on
   the old manager and `pause()` on the old vault. Contracts of version 1 trust their
   relayer more than those of version 2 do, so until this is done, and until the last
   subscriber is gone, take extra care of that key. It has no daily limit for cancelling
   there.

Do not `pause()` the old manager while it has subscribers: that stops the charges too.
[The contracts' README](packages/contracts/README.md#replacing-contracts-that-are-in-use)
has every step and what to check.

## Run it without Docker

For development. Needs Node.js 24 and pnpm 9.15.4 (`corepack enable pnpm`). In `.env` set
`DATABASE_URL` as well: `postgresql://paylix:YOUR_DB_PASSWORD@127.0.0.1:5432/paylix`.

```bash
pnpm install
docker compose -f docker-compose.dev.yml up -d --wait   # only Postgres, on 127.0.0.1:5432
pnpm --filter @paylix/db db:migrate
pnpm dev                                                # dashboard :3000, docs :3001, indexer
```

Stop the containers `web` and `indexer` first if they run on the same machine. The tools
are then `pnpm --filter @paylix/indexer ops stuck` and `... repair`.

## When something does not work

| You see | Reason |
|---|---|
| `set it in .env` when you start | That setting is empty. |
| The build stops at `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is required` | See step 2. |
| `migrate` cannot reach `127.0.0.1:5432` | `DATABASE_URL` is set for use without Docker. Make it empty. |
| `migrate` says `password authentication failed` | `DB_PASSWORD` changed after the database was made. Put the old one back, or change it in the database (see Upgrade). |
| `Paylix cannot start:` in the log of `web` | The lines below it name the settings. |
| "Payment processing unavailable" in the dashboard | The indexer does not run or cannot read the network: `docker compose logs indexer`. |
| `[Keeper] STOPPED` in the log of `indexer` | The contract does not accept the key. The line says which wallet it wants. |
| A bill "cannot be mailed" although mail works | No owner of that team has confirmed their address: the owner opens their user settings and chooses **Send the link**. |
| You sign in and land on the sign-in page again | The address is not `https`, or not the one in `BETTER_AUTH_URL`. |
| The checkout still shows the old network | Run `docker compose up -d --build`. |
| Postgres refuses the password on Windows | Write `127.0.0.1` instead of `localhost`. |

Questions: [issues](https://github.com/JanoTheDev/paylix/issues). Security holes:
[SECURITY.md](SECURITY.md), never in public.
