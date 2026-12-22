import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Going live" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Going live"
        description="A list to go through before the first real payment. Test data does not come along, so a few things are made again."
      />
      <SectionHeading>In the dashboard, in live mode</SectionHeading>
      <List
        items={[
          "Set the default payout wallet under **Settings, Payments**. Send a small amount to it and move it on, so you know that you hold the key.",
          "Fill in **Settings, Business Profile**: it is printed on invoices. Without a legal name **and** a support email no invoice is mailed.",
          "Create your products with real prices. The form takes 10 for 10 USDC. The API takes `10000000`: see [prices](/products#prices).",
          "Create your webhook endpoint and copy its new secret.",
          "Create a live key.",
          "Give your team the right [roles](/team).",
        ]}
      />
      <SectionHeading>In your app</SectionHeading>
      <P>The code stays the same. These values change, and `ACCEPT_TEST_EVENTS` goes:</P>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com
PAYLIX_SECRET_KEY=sk_live_...
PAYLIX_PRODUCT_ID=...                  # the id of the live product
PAYLIX_WEBHOOK_SECRET=whsec_...        # of the live endpoint`}</CodeBlock>
      <List
        items={[
          "The customer id comes from the session on your server.",
          "Orders are fulfilled by the webhook, not by the success page.",
          "The webhook checks the signature and does its work once per event id.",
          "The webhook skips events with `livemode` false, as the printed handlers do. **Send test** sends those to a live endpoint too.",
          "A failed call to Paylix shows the buyer a message and gives you a line in the log with `code` and `requestId`.",
          "If you give prices by network and token, they name the live network, such as `base` for `base-sepolia`.",
        ]}
      />
      <SectionHeading>Try it with real money</SectionHeading>
      <List
        ordered
        items={[
          "Make a product of 1 USDC and buy it from another wallet.",
          "Check that the order is paid in your app, the money is in the payout wallet and the invoice is right.",
          "Refund it: see [refunds](/refunds).",
          "If you sell subscriptions, subscribe and cancel in the portal.",
        ]}
      />
      <SectionHeading>When you run the server yourself</SectionHeading>
      <P>
        Read [SELFHOST.md](https://github.com/JanoTheDev/paylix/blob/master/SELFHOST.md) to the end. Above all: new keys
        for every wallet, a multisig as owner of the contracts, a backup of the database that you have restored once, and
        `OPERATOR_EMAIL` so that somebody hears it when a wallet runs out of gas.
      </P>
      <Callout variant="warning" title="No outside audit">
        The contracts have automatic tests but have not been audited by an outside company. Start with small amounts.
      </Callout>
    </>
  );
}
