import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, Sample, SectionHeading, SubsectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Verify signatures" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Verify signatures"
        description="Every event is signed with the secret of your endpoint. Check it before you believe the body."
      />
      <SectionHeading>With the SDK</SectionHeading>
      <Sample file="quickstart/app/api/webhooks/paylix/route.ts" />
      <P>
        `webhooks.parse` checks the signature and its age and returns a typed event. It throws
        `WebhookVerificationError` on anything it cannot trust, a missing secret included. `webhooks.verifyAsync` only
        answers true or false. Both work in Node, Cloudflare Workers, Deno and Bun.
      </P>
      <SectionHeading>How it works</SectionHeading>
      <CodeBlock language="text">{`x-paylix-signature: t=1767225600,v1=e9b5623e58ffd3da...`}</CodeBlock>
      <List
        ordered
        items={[
          "`t` is the moment of sending in Unix seconds. Refuse it when it is more than 5 minutes from now, so that nobody can send you an old event again.",
          "Compute HMAC-SHA256 with your secret over `t`, a dot and the raw body. Use the whole secret, `whsec_` included.",
          "Compare the hex result with `v1` in constant time.",
          "There can be two `v1` values for 24 hours after you replace the secret. One match is enough.",
        ]}
      />
      <Callout variant="warning" title="The raw body">
        Sign the bytes as they came in. JSON that was parsed and written again can differ in spaces or order.
      </Callout>
      <SectionHeading>Node.js without the SDK</SectionHeading>
      <Sample file="webhooks/verify.ts" as="verify.ts" />
      <SectionHeading>Python</SectionHeading>
      <Sample file="webhooks/verify.py" as="verify.py" />
      <SubsectionHeading>Flask</SubsectionHeading>
      <Sample file="webhooks/app.py" as="app.py" />
      <SectionHeading>Go</SectionHeading>
      <Sample file="webhooks/verify.go" as="verify.go" />
      <SubsectionHeading>net/http</SubsectionHeading>
      <Sample file="webhooks/server.go" as="server.go" />
      <SectionHeading>Ruby</SectionHeading>
      <Sample file="webhooks/verify.rb" as="verify.rb" />
      <SubsectionHeading>Sinatra</SubsectionHeading>
      <Sample file="webhooks/app.rb" as="app.rb" />
      <SectionHeading>Check your own code</SectionHeading>
      <P>
        Each sample on this page gives the right answer for these values. Pass the moment as the current time, because
        the signature is old. With any other secret or body the answer must be false.
      </P>
      <Table
        head={["Value", "Content"]}
        rows={[
          ["Secret", "`whsec_paylix_docs_example`"],
          ["Moment", "`1767225600`"],
        ]}
      />
      <Sample file="webhooks/vector.json" as="body, one line without a line break at the end" />
      <Sample file="webhooks/vector.txt" as="x-paylix-signature" />
    </>
  );
}
