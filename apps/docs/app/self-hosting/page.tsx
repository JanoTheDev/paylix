import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Self-hosting" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Self-hosting"
        description="What a Paylix server consists of, and the shortest way to one for testing. The full guide is SELFHOST.md in the repository."
      />
      <SectionHeading>The parts</SectionHeading>
      <Table
        head={["Part", "What it does"]}
        rows={[
          ["Web app", "Dashboard, checkout, portal and API. Its **relayer** wallet pays the gas for buyers."],
          ["Indexer", "Watches the network, books payments, charges subscriptions, sends webhooks and mail. Run it always."],
          ["PostgreSQL", "All data. Back it up."],
          ["Two contracts", "`PaymentVault` and `SubscriptionManager`, which you deploy yourself."],
        ]}
      />
      <SectionHeading>What you need</SectionHeading>
      <List
        items={[
          "Node.js 24, pnpm 9.15.4 and Docker.",
          "[Foundry](https://book.getfoundry.sh/getting-started/installation) to deploy the contracts. On Windows it runs in WSL.",
          "An RPC address for your network, from Alchemy for example.",
          "New wallets with gas for deploying and for the relayer. For testing the relayer can do both jobs of the indexer too.",
        ]}
      />
      <SectionHeading>Start a test server</SectionHeading>
      <CodeBlock language="bash">{`git clone https://github.com/JanoTheDev/paylix.git
cd paylix
corepack enable pnpm
pnpm install
cp .env.example .env`}</CodeBlock>
      <P>
        Deploy the contracts for the network you choose, as step 3 of
        [SELFHOST.md](https://github.com/JanoTheDev/paylix/blob/master/SELFHOST.md) says, and fill in `.env`:
      </P>
      <Table
        head={["Variable", "Value"]}
        rows={[
          ["`DB_PASSWORD`", "The password of the database: `openssl rand -hex 24`."],
          ["`DATABASE_URL`", "`postgresql://paylix:YOUR_DB_PASSWORD@127.0.0.1:5432/paylix`. Leave it empty when you run everything in Docker."],
          ["`BETTER_AUTH_SECRET`", "A random value: `openssl rand -base64 32`. Without it, or with the example, the web app does not start in production."],
          ["`BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL`", "The public address of the server."],
          ["`NEXT_PUBLIC_NETWORK`", "The network key, for example `base-sepolia`."],
          ["`BASE_SEPOLIA_RPC_URL`", "The RPC address. The name starts with the network key."],
          ["`BASE_SEPOLIA_PAYMENT_VAULT`", "From the deploy."],
          ["`BASE_SEPOLIA_SUBSCRIPTION_MANAGER`", "From the deploy."],
          ["`NEXT_PUBLIC_MOCK_USDC_ADDRESS`", "The test USDC from the deploy. Other test networks have a name of their own: see SELFHOST.md."],
          ["`RELAYER_PRIVATE_KEY`", "The wallet that pays gas. Web app and indexer both need it."],
          ["`KEEPER_PRIVATE_KEY`", "The wallet that charges subscriptions. The contract has to accept it: use the relayer's key, or the one given as `KEEPER_ADDRESS` at the deploy."],
          ["`MOCK_USDC_MINTER_PRIVATE_KEY`", "For the test faucet: the key that deployed the test USDC."],
          ["`OPERATOR_EMAIL`", "Who gets alerts about the server."],
        ]}
      />
      <CodeBlock language="bash">{`docker compose -f docker-compose.dev.yml up -d --wait
pnpm --filter @paylix/db db:migrate
pnpm dev`}</CodeBlock>
      <P>
        Open `http://localhost:3000`, register, and go on with step 2 of the [quickstart](/quickstart). `pnpm dev` starts the
        web app and the indexer. To run everything in Docker instead, use `docker compose up -d --build`; it prepares
        the database by itself.
      </P>
      <SectionHeading>Who can sign in</SectionHeading>
      <List
        items={[
          "`DISABLE_SIGNUP=true` lets only invited people register, and the very first account.",
          "People can turn on two-step login in their account settings. They get backup codes to keep.",
          "Somebody is locked out and the server sends no mail? `node packages/db/scripts/reset-link.mjs <email>` prints a link for a new password. Add `--without-two-step` when they lost their second step too.",
          "`TRUSTED_PROXY_HOPS` is the number of proxies in front of the web app: 1 if you do not set it, 0 for none. With a wrong number the limits on requests count the wrong address. Behind a CDN the proxy needs a setting too: step 5 of SELFHOST.md has it.",
        ]}
      />
      <Callout variant="danger" title="This is a test server">
        For real money read all of SELFHOST.md: HTTPS, a multisig as owner, separate keys, backups and updates.
      </Callout>
      <SectionHeading>Watch it</SectionHeading>
      <List
        items={[
          "`GET /api/health` is for an uptime monitor and needs no login. It answers 200, or 503 when the database, the indexer or a network is failing.",
          "With `OPERATOR_EMAIL` and [mail](/email-notifications#set-up-the-server) set up, you hear when a wallet runs low on gas, when charges or webhooks fail in numbers and when payments cannot be matched. The same lines are in the log.",
          "The dashboard shows a banner when the indexer is behind.",
          "`pnpm --filter @paylix/indexer repair` compares subscriptions with the network and prints what differs. With `--apply` it corrects the database.",
        ]}
      />
    </>
  );
}
