import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading, SubsectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Troubleshooting" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Troubleshooting"
        description="What you see, why, and what to do. Every error code is on the errors page."
      />
      <SectionHeading>Calls to the API</SectionHeading>
      <Table
        head={["What you see", "Why", "What to do"]}
        rows={[
          ["401 `unauthorized`", "The key is wrong, revoked, or from another server.", "Copy it again. Check that `PAYLIX_URL` is the same Paylix."],
          ["404 `not_found` for an id you can see", "It belongs to the other mode or another team.", "Use the key of the same mode."],
          ["`payout_wallet_error`", "There is no payout wallet for this network.", "Set one under **Settings, Payments**."],
          ["`network_unavailable`", "The price or link is on a network this server does not have.", "Use the network of the server: see [chains](/supported-chains)."],
          ["`invalid_price`", "The amount is not a whole number in the smallest unit or is out of range, there are two prices for one token, or the product has a trial and the token cannot be used for one.", "See [prices](/products#prices) and [free trials](/free-trials)."],
          ["`invalid_response` in the SDK", "The address answers with something that is not Paylix.", "Check `backendUrl`: no path and no `/api`."],
          ["429 `rate_limited`", "Too many requests.", "Wait for `Retry-After`, or a minute when it is not there: see [rate limits](/rate-limits)."],
        ]}
      />
      <SectionHeading>At the checkout</SectionHeading>
      <SubsectionHeading>The buyer has the money, but the page says too little</SubsectionHeading>
      <P>
        It is on another network, or it is another version of the token. USDC and bridged USDC.e are two tokens.
      </P>
      <SubsectionHeading>The wallet asks for gas</SubsectionHeading>
      <P>
        USDT, WETH, WBTC and most DAI need an approval once per wallet. That is a transaction of the buyer's own. USDC
        needs none.
      </P>
      <SubsectionHeading>The payment was seen but is not complete</SubsectionHeading>
      <P>
        The network still has to confirm it, which takes seconds on most networks and minutes on Ethereum. If it stays that
        way, the indexer of the server is behind or stopped. No money is lost: it books the payment when it is back.
      </P>
      <SectionHeading>Webhooks</SectionHeading>
      <Table
        head={["What you see", "Why", "What to do"]}
        rows={[
          ["Nothing arrives", "The endpoint is off, in the other mode, or not subscribed to the event.", "Look at the endpoint and its deliveries in the dashboard."],
          ["The address is refused", "It is private, or not https.", "Use a [tunnel](/webhook-testing)."],
          ["The signature is wrong", "The body was parsed first, or it is the secret of another endpoint.", "Pass the raw body: see [verify signatures](/webhook-verification)."],
          ["Failed with status 301 or 308", "Your server redirects, and Paylix does not follow.", "Enter the final address: with or without `www`, with or without the last slash."],
          ["Timeout", "Your handler takes more than 10 seconds.", "Answer first, then work."],
          ["An order is fulfilled twice", "An event arrived twice.", "Save the event id: see [duplicates](/webhook-delivery#the-same-event-twice)."],
        ]}
      />
      <SectionHeading>Subscriptions</SectionHeading>
      <Table
        head={["What you see", "Why"]}
        rows={[
          ["`past_due`", "The wallet holds too little or the approval is gone: see [failed payments](/failed-payments)."],
          ["No trial for a customer", "They had one, or gave no email address: see [who gets a trial](/free-trials#who-gets-a-trial)."],
          ["`paused_by_other_party`", "The customer paused it, so only they can resume."],
          ["No renewals at all", "The indexer is not running, or its wallet has no gas. The operator gets a mail about the latter."],
        ]}
      />
      <SectionHeading>Ask for help</SectionHeading>
      <List
        items={[
          "Note the `requestId` of the error, or the header `x-request-id` of the answer. For a 5xx the operator finds the request in the log with it. Other errors are not logged there: send the `code` and the message.",
          "Open an [issue on GitHub](https://github.com/JanoTheDev/paylix/issues) for a bug. Leave out keys, secrets and customer data.",
          "Report a security hole in private, as [SECURITY.md](https://github.com/JanoTheDev/paylix/blob/master/SECURITY.md) says.",
        ]}
      />
    </>
  );
}
