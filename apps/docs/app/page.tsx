import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "What Paylix is" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="What Paylix is"
        description="Open-source payments in stablecoins and other tokens, on your own server. One-time payments and subscriptions, straight from the buyer's wallet to yours."
      />
      <P>
        You create a checkout from your server, or share a link. The buyer connects a wallet and signs. Paylix
        sends the payment to the network and pays the gas, so with USDC the buyer needs only the token itself. When the
        payment is confirmed, Paylix makes an invoice and calls your server.
      </P>
      <List
        items={[
          "**Nobody holds the money.** A contract moves it from the buyer to you in one transaction and splits off the platform fee, 0.5% unless the operator set another.",
          "**Subscriptions renew by themselves.** The buyer signs once; Paylix collects every period and tells you when it cannot.",
          "**You run it.** Dashboard, checkout, customer portal and API are one server with a database. Teams on it are separate from each other.",
        ]}
      />
      <SectionHeading>Where to start</SectionHeading>
      <List
        items={[
          "[Quickstart](/quickstart): from nothing to a paid test order.",
          "[Payment links](/payment-links): sell without writing code.",
          "[Subscriptions](/subscriptions): how renewals, trials and failed payments work.",
          "[Webhooks](/webhooks): how your server hears about payments.",
          "[Self-hosting](/self-hosting): run your own Paylix.",
        ]}
      />
      <SectionHeading>What it does not do</SectionHeading>
      <List
        items={[
          "Solana, Bitcoin and Litecoin are not available yet. See [chains and tokens](/supported-chains).",
          "Paylix is not the seller of your products. You set the tax rates and you file the taxes.",
          "Prices are amounts of a token. One price in dollars across several coins does not exist yet, nor does billing by usage.",
        ]}
      />
    </>
  );
}
