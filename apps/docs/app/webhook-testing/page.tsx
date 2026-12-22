import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Test webhooks on your machine" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Test webhooks on your machine"
        description="Paylix does not call addresses such as localhost. Use a tunnel, or call your handler yourself."
      />
      <SectionHeading>With a tunnel</SectionHeading>
      <P>A tunnel gives your machine a public https address. With cloudflared, which needs no account:</P>
      <CodeBlock language="bash">{`cloudflared tunnel --url http://localhost:3000`}</CodeBlock>
      <List
        ordered
        items={[
          "Add the printed address with your path, for example `https://words-in-a-row.trycloudflare.com/api/webhooks/paylix`, as an endpoint in test mode.",
          "Put its secret into your `.env` and restart your app.",
          "Press **Send test** on the endpoint, or pay a test checkout.",
        ]}
      />
      <P>The address changes when you restart the tunnel. Change it on the endpoint then; the secret stays.</P>
      <SectionHeading>When Paylix runs on your machine too</SectionHeading>
      <P>
        Set `WEBHOOK_ALLOW_PRIVATE_URLS=true` for both the web app and the indexer, and use `http://localhost:3000/...`
        as the address. If Paylix runs in Docker, write `host.docker.internal` for `localhost`.
      </P>
      <Callout variant="danger" title="Only on your own machine">
        On a server this setting lets every team member make Paylix call addresses inside your network.
      </Callout>
      <SectionHeading>In your own tests</SectionHeading>
      <P>Sign an event with your secret and call the handler. No Paylix is needed:</P>
      <Sample file="quickstart/test/deliver.ts" as="test/deliver.ts" />
      <P>The [event reference](/webhook-events) has an example of every event to copy.</P>
      <SectionHeading>What a test event is</SectionHeading>
      <P>
        **Send test** sends example data to an endpoint, signed like a real event and with `livemode` false. The ids in it
        belong to nothing. The endpoint must be subscribed to that event, and there are at most 20 a minute per team. The printed handlers do the work for it only where `ACCEPT_TEST_EVENTS=true` is
        set, and answer 200 without doing anything elsewhere.
      </P>
    </>
  );
}
