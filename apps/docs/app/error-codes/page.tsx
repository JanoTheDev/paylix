import type { Metadata } from "next";
import { API_ERROR_CODES } from "@paylix/config/api-contract";
import { CodeBlock, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Errors" };

const rows = (audience: string) =>
  Object.entries(API_ERROR_CODES)
    .filter(([, code]) => code.audience === audience)
    .map(([name, { status, meaning }]) => [`\`${name}\``, String(status), meaning]);

const HEAD = ["Code", "Status", "Meaning"];

export default function Page() {
  return (
    <>
      <PageHeading
        title="Errors"
        description="Every failure has a status, a code that stays the same, and a text for people. Decide on the code."
      />
      <CodeBlock language="json">{`{
  "error": {
    "code": "not_found",
    "message": "Product not found"
  }
}`}</CodeBlock>
      <SectionHeading>In the SDK</SectionHeading>
      <P>Every failed call throws a `PaylixError`, also when the network is down.</P>
      <CodeBlock language="ts">{`import { PaylixError } from "@paylix/sdk";

try {
  await paylix.refundPayment({ paymentId, amount: 500, txHash });
} catch (err) {
  if (!(err instanceof PaylixError)) throw err;
  if (err.code === "tx_not_found") return tryAgainLater();
  console.error(err.status, err.code, err.message, err.requestId);
}`}</CodeBlock>
      <Table
        head={["`type`", "When"]}
        rows={[
          ["`authentication`", "401: the key is missing, wrong or revoked."],
          ["`permission`", "403: the key may not do this."],
          ["`not_found`", "404: nothing with this id in this team and mode."],
          ["`invalid_request`", "Other 4xx: the request cannot work as it is. Look at `code`."],
          ["`rate_limit`", "429: wait `retryAfterSeconds`, or a minute when it is not set."],
          ["`api`", "5xx, or an answer that is not from Paylix. The SDK already tried again."],
          ["`connection`", "No connection: address, DNS or TLS."],
          ["`timeout`", "No complete answer within `timeoutMs`."],
        ]}
      />
      <List
        items={[
          "`requestId` names the request. The log of the server has it for 5xx errors, so give it to the operator then.",
          "New codes are added over time. Treat an unknown one by its status.",
        ]}
      />
      <SectionHeading>Codes of the API</SectionHeading>
      <Table head={HEAD} rows={rows("api")} />
      <SectionHeading>Codes of the checkout page</SectionHeading>
      <P>The buyer sees a text for these. You meet them only when you build your own checkout.</P>
      <Table head={HEAD} rows={rows("checkout")} />
      <SectionHeading>Codes of the customer portal</SectionHeading>
      <Table head={HEAD} rows={rows("portal")} />
      <SectionHeading>Codes of the dashboard</SectionHeading>
      <Table head={HEAD} rows={rows("dashboard")} />
    </>
  );
}
