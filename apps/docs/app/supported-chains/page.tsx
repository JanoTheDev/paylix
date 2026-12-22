import type { Metadata } from "next";
import { Callout, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Chains and tokens" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Chains and tokens"
        description="What the code supports. Which of these a server offers depends on where its operator deployed the contracts."
      />
      <SectionHeading>Networks</SectionHeading>
      <Table
        head={["Network key", "Test network", "Tokens"]}
        rows={[
          ["`ethereum`", "`ethereum-sepolia`", "USDC, USDT, DAI, WETH, WBTC, PYUSD"],
          ["`base`", "`base-sepolia`", "USDC, DAI, WETH"],
          ["`arbitrum`", "`arbitrum-sepolia`", "USDC, USDT, DAI, WETH, WBTC"],
          ["`optimism`", "`op-sepolia`", "USDC, USDT, DAI, WETH, WBTC"],
          ["`polygon`", "`polygon-amoy`", "USDC, USDT, DAI, WETH, WBTC"],
          ["`bnb`", "`bnb-testnet`", "USDT, DAI, WETH"],
          ["`avalanche`", "`avalanche-fuji`", "USDC, USDT, DAI, WETH, WBTC"],
        ]}
      />
      <P>
        Test networks have a test USDC only. The contracts also hold a list of accepted tokens: the deploy scripts
        add USDC, and the operator adds others. A price in a token that is not accepted is refused with
        `network_unavailable` or `invalid_price`.
      </P>
      <Callout title="One network per server">
        A server works with the one network its operator set, a test network or a real one. A price, link or checkout on a network this server does not offer is refused with 409 `network_unavailable`.
      </Callout>
      <SectionHeading>Not available yet</SectionHeading>
      <P>
        Solana, Bitcoin and Litecoin have names in the SDK, but no server can take payments on them. USDC on BNB
        Chain cannot be paid either: that token supports none of the signatures below.
      </P>
      <SectionHeading>How buyers sign</SectionHeading>
      <P>The checkout picks the right way for the token. You need this only when reading code or a failed payment.</P>
      <Table
        head={["Signature", "Tokens", "One-time", "Subscriptions", "Trials, plan changes, once and repeating coupons"]}
        rows={[
          ["EIP-2612 permit", "USDC, PYUSD", "Yes", "Yes", "Yes"],
          ["Permit2", "USDT, WETH, WBTC, DAI outside Ethereum", "Yes", "Yes", "No"],
          ["DAI permit", "DAI on Ethereum", "Yes", "No", "No"],
        ]}
      />
      <P>
        Permit2 needs an approval once per wallet and token. That is a transaction of the buyer's own, so for it
        they need a little gas. The checkout leads them through it.
      </P>
      <SectionHeading>Amounts and decimals</SectionHeading>
      <P>
        A price is a whole number in the token's smallest unit, and tokens differ: 10 USDC is `10000000` on Base (6
        decimals), 10 DAI is `10000000000000000000` (18 decimals), 0.001 WBTC is `100000` (8 decimals). On BNB Chain
        USDT has 18 decimals.
      </P>
    </>
  );
}
