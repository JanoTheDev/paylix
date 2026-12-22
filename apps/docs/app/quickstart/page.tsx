import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Quickstart" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Quickstart"
        description="From an empty account to a paid test order that your server knows about. You need a Paylix in test mode, a browser wallet, and a server that runs TypeScript."
      />
      <SectionHeading>1. Get a Paylix in test mode</SectionHeading>
      <P>
        Sign in to the one your team uses, or [start your own](/self-hosting). The dashboard says **Test mode** at
        the top. These steps use Base Sepolia; put the network key of your server where `base-sepolia` stands.
      </P>
      <SectionHeading>2. Say where the money goes</SectionHeading>
      <P>
        Open **Settings, Payments** and set the default payout wallet. It belongs to the team, and only an owner or
        admin can change it. Without it no checkout can be made (`payout_wallet_error`).
      </P>
      <SectionHeading>3. Make a key</SectionHeading>
      <P>
        Open **API Keys** and create a secret key. It starts with `sk_test_` and is shown once. Keep it on your
        server.
      </P>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com     # your Paylix
PAYLIX_SECRET_KEY=sk_test_...
PAYLIX_PRODUCT_ID=                     # step 4
PAYLIX_WEBHOOK_SECRET=                 # step 7
TEST_WALLET=0x...                      # the address of your browser wallet
APP_URL=http://localhost:3000          # your app`}</CodeBlock>
      <Sample file="client.ts#client" as="lib/paylix.ts" />
      <SectionHeading>4. Create a product and get test money</SectionHeading>
      <P>
        Run this once and put the id it prints into `.env`. You can also create the product in the dashboard;
        its id is on the product page. The faucet gives a wallet 1,000 test USDC a day.
      </P>
      <Sample file="quickstart/setup.ts" as="setup.ts" />
      <SectionHeading>5. Create a checkout on your server</SectionHeading>
      <P>
        A form or button on your page posts to this route, and the buyer lands on the checkout. `currentUser` and
        `orders` stand for your own login and database.
      </P>
      <Sample file="quickstart/checkout.ts" as="app/api/checkout/route.ts" />
      <Callout variant="warning" title="Take the customer id from your session">
        If the browser may send it, a visitor can name somebody else. See [customers and ids](/customers).
      </Callout>
      <SectionHeading>6. Pay</SectionHeading>
      <P>
        Press your button, connect the wallet, pick USDC and sign. You need no gas. The page first says that the
        payment was seen, and shows it as paid when the network has confirmed it.
      </P>
      <P>
        Then the buyer goes to your `successUrl`. Anyone can open that address, so ask Paylix whether the order is
        paid:
      </P>
      <Sample file="quickstart/thanks.ts" as="lib/is-paid.ts" />
      <SectionHeading>7. Let Paylix tell your server</SectionHeading>
      <P>
        A buyer can close the page before coming back, so fulfil orders from the webhook. Add your endpoint under
        **Webhooks**, choose the event `payment.confirmed`, and copy the secret into `PAYLIX_WEBHOOK_SECRET`. Paylix
        must be able to reach the address: see [test on your machine](/webhook-testing).
      </P>
      <Sample file="quickstart/webhook.ts" as="app/api/webhooks/paylix/route.ts" />
      <P>Press **Send test** on the endpoint, then pay once more. The delivery list shows what your server answered.</P>
      <SectionHeading>Next</SectionHeading>
      <List
        items={[
          "Other servers than Next.js: [frameworks](/frameworks).",
          "Monthly instead of once: [subscriptions](/subscriptions).",
          "Real money: the [going live](/going-live) checklist.",
          "Something does not work: [troubleshooting](/troubleshooting).",
        ]}
      />
    </>
  );
}
