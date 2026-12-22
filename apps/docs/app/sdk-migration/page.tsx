import type { Metadata } from "next";
import { CodeBlock, List, P, PageHeading, SectionHeading, SubsectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "SDK migration" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="SDK migration"
        description="What to change in your code for a new version of @paylix/sdk."
      />
      <P>
        While the version starts with 0, a change that breaks code comes with a new second number, such as 0.1 to 0.2. The
        [full changelog](https://github.com/JanoTheDev/paylix/blob/master/packages/sdk/CHANGELOG.md) is in the package.
      </P>
      <SectionHeading>From 0.1 to 0.2</SectionHeading>
      <P>Update the server first: the new methods need its new routes. Then check these five points.</P>
      <SubsectionHeading>Publishable keys</SubsectionHeading>
      <P>`new Paylix()` throws on a `pk_` key. No endpoint ever took one. Use an `sk_` key on your server.</P>
      <SubsectionHeading>Webhook signatures</SubsectionHeading>
      <P>
        Signatures of the form `sha256=...` are refused, because they had no time in them. If your tests make a signature
        by hand, use `webhooks.sign`. The new `webhooks.parse` checks and types an event in one call:
      </P>
      <CodeBlock language="ts">{`// before
if (!webhooks.verify({ payload, signature, secret })) return new Response("Invalid", { status: 400 });
const event = JSON.parse(payload);

// now, throws WebhookVerificationError
const event = webhooks.parse({ payload, signature, secret });`}</CodeBlock>
      <SubsectionHeading>Changing a wallet</SubsectionHeading>
      <P>
        `updateSubscriptionWallet` returns `checkoutUrl`. Send the customer there to sign: see
        [change plan or wallet](/plan-changes).
      </P>
      <SubsectionHeading>Long waits</SubsectionHeading>
      <P>
        When the server asks for more than 8 seconds, the SDK throws at once instead of trying too early. Read
        `retryAfterSeconds`.
      </P>
      <SubsectionHeading>Answers that are not JSON</SubsectionHeading>
      <P>They throw `invalid_response` instead of returning `undefined`. Usually `backendUrl` is wrong.</P>
      <SectionHeading>Changes of the server that you notice</SectionHeading>
      <List
        items={[
          "`checkoutUrl` has a `key`. Send the buyer to the address as it is.",
          "`customerId` in events is always your own id.",
          "Webhooks are tried eight times over about three days. Save event ids to do the work once.",
          "Private and plain http webhook addresses are refused.",
        ]}
      />
    </>
  );
}
