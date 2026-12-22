# Contributing to Paylix

Thanks for your interest in contributing to Paylix! This guide takes you from
a fresh clone to an open pull request.

## Prerequisites

| Tool | Version | Needed for |
|------|---------|------------|
| Node.js | 24 (see [`.nvmrc`](.nvmrc)) | everything |
| pnpm | 9.15.4 — `corepack enable pnpm` installs the pinned version | everything |
| Docker + Docker Compose | a current version | the Postgres container, `packages/e2e` |
| Foundry (`forge`, `cast`) | latest via [`foundryup`](https://getfoundry.sh) | touching `packages/contracts` |
| anchor-cli + solana-cli | anchor 0.30.1 | touching `packages/solana-program` |

On **Windows**: Foundry must run under WSL — native Windows Foundry is not
supported by this repo's scripts. And use `127.0.0.1` rather than `localhost`
in `DATABASE_URL`, because Windows resolves `localhost` to IPv6 first and
Postgres auth fails.

## Getting Started

1. Fork the repository
2. Clone your fork and create a branch:

```bash
git clone https://github.com/<your-username>/paylix.git
cd paylix
git checkout -b my-feature
```

3. Install dependencies:

```bash
pnpm install
```

4. Start the development database and services:

```bash
cp .env.example .env
# Fill it in as SELFHOST.md, steps 2 and 3, says, and set DATABASE_URL too:
#   postgresql://paylix:YOUR_DB_PASSWORD@127.0.0.1:5432/paylix
docker compose -f docker-compose.dev.yml up -d --wait
pnpm --filter @paylix/db db:migrate
pnpm dev
```

`pnpm dev` runs every app and package through Turborepo. The dashboard is on
<http://localhost:3000> and the docs site on <http://localhost:3001>. To run
just one:

```bash
pnpm --filter @paylix/web dev
pnpm --filter @paylix/indexer dev
pnpm --filter @paylix/docs dev
```

Without the indexer running, payments never leave `pending` and the dashboard
shows a "Payment processing unavailable" banner — that is expected, not a bug.

## Project Structure

```text
apps/
  web/          Next.js dashboard + API + checkout
  docs/         Hand-rolled Next.js docs site (no MDX — every page is a .tsx
                component, with a build-time regex search index)
packages/
  sdk/          @paylix/sdk — TypeScript client library, zero workspace deps
  contracts/    Solidity contracts (Foundry)
  db/           Drizzle schema + migrations — shared by web AND indexer
  indexer/      EVM event listener + subscription keeper
  mailer/       Email delivery
  config/       Network registry + shared tsconfigs
  e2e/          A whole Paylix on your machine, for tests that pay
  utxo-watcher/, utxo-indexer/, solana-program/, solana-indexer/
                Unfinished work for Bitcoin, Litecoin and Solana. Does not run yet
```

Two things bite newcomers:

- **`packages/sdk` must not import from any workspace package.** It is
  published standalone to npm. Copy the type instead of adding a
  `workspace:*` dependency.
- **`packages/db` is read by both `apps/web` and `packages/indexer`.** A
  schema change has to be considered from both sides.

## Adding a docs page

The docs site is not MDX-driven. Adding a page takes three edits:

1. Create `apps/docs/app/<slug>/page.tsx`
2. Register it in the nav — `apps/docs/lib/nav.ts`
3. It is picked up by `apps/docs/app/sitemap.ts` and the search index
   automatically, both of which walk `app/**/page.tsx`

## Development Workflow

### Running Tests

```bash
pnpm test                                 # every TypeScript package via turbo
pnpm --filter @paylix/sdk test            # SDK
pnpm --filter @paylix/web test            # web app
pnpm --filter @paylix/indexer test        # indexer
pnpm --filter @paylix/config test         # network registry
pnpm --filter @paylix/mailer test         # mailer
```

Tests against a real database run when `TEST_DATABASE_URL` names a throwaway Postgres
with the migrations applied; without it they are skipped here, but not in CI:

```bash
docker run -d --name paylix-test-db -p 127.0.0.1:5433:5432 -e POSTGRES_PASSWORD=test postgres:16-alpine
export TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:5433/postgres
DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @paylix/db exec drizzle-kit migrate
```

[`packages/e2e`](packages/e2e/README.md) starts everything with local chains and pays
in it. Run it when you touch checkout, billing, the indexer or the contracts.

A single file:

```bash
pnpm --filter @paylix/web test -- path/to/file.test.ts
```

`@paylix/contracts` now has a real `"test": "forge test"`, so `pnpm test`
invokes Foundry as part of the fan-out — **it fails if `forge` is not on your
`PATH`**. On Windows, where Foundry runs under WSL, run the TypeScript
packages individually and drive `forge` through WSL:

```bash
# macOS / Linux
cd packages/contracts && forge test

# Windows (Foundry lives in WSL)
wsl bash -lc "cd /mnt/c/<path>/paylix/packages/contracts && ~/.foundry/bin/forge test"
```

`@paylix/solana-program` has no `test` script — its Anchor suite is behind
`test:anchor` so it stays out of the `pnpm test` fan-out:

```bash
pnpm --filter @paylix/solana-program test:anchor
```

### Typecheck and lint

```bash
pnpm typecheck    # tsc --noEmit across every TypeScript workspace
pnpm lint         # biome everywhere, eslint too in apps/web
pnpm lint:fix     # biome lint --write across the repo (config: biome.jsonc)
```

### Database Changes

If you modify the Drizzle schema in `packages/db`:

```bash
pnpm --filter @paylix/db db:generate
pnpm --filter @paylix/db db:migrate
```

Commit the generated files under `packages/db/migrations/`. CI fails if they do not
match the schema, and runs them on an empty database and on an old one with data.
Never change a migration that is on `master`, not even a comment: servers have run it.

### Docker

`bash .github/smoke.sh` builds the images, starts them as `SELFHOST.md` says with a
local chain, and checks ports, users, keys and health. It needs only Docker and must
not find an `.env`. CI runs it too.

## Pull Requests

1. Keep PRs focused — one feature or fix per PR
2. Add tests for new functionality
3. Make sure `pnpm test`, `pnpm typecheck` and `pnpm lint` pass locally before pushing
4. Write a clear PR description explaining what changed and why
5. The check `ci-ok` must be green. It sums up all others in `.github/workflows/ci.yml`; for contracts that includes `forge test --fuzz-runs 1000` and Slither without findings of medium or higher
6. If you changed anything an operator has to do, update `SELFHOST.md` in the same PR

## Commit Messages

Use clear, descriptive commit messages. We loosely follow conventional commits:

```
feat: add subscription pause/resume API
fix: handle permit front-run in PaymentVault
docs: update SDK quick start example
test: add dunning retry coverage for indexer
```

## Reporting Issues

- Use GitHub Issues for bugs and feature requests
- For security vulnerabilities, see [SECURITY.md](SECURITY.md) instead — do not
  open a public issue

Please also read our [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Paylix is licensed under [AGPL-3.0](LICENSE). Two consequences worth being
explicit about:

- By contributing, you agree your contributions are licensed under AGPL-3.0.
- The AGPL's network clause applies to this project. If you modify Paylix and
  offer the modified version to third parties as a hosted service, you must
  make your modified source available to those users. Running an unmodified
  copy, or a modified copy purely internally, carries no such obligation.
