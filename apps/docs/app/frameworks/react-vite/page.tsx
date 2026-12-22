import type { Metadata } from "next";
import { Callout, CodeBlock, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "React (Vite)" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="React (Vite)"
        description="A page in the browser cannot call Paylix itself. It needs a small server that holds the key."
      />
      <SectionHeading>Server</SectionHeading>
      <P>
        Take the [Express server](/frameworks/express) as it is. It has the checkout and the webhook route. Let Vite pass
        requests on to it while you develop:
      </P>
      <CodeBlock language="ts" filename="vite.config.ts">{`import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/checkout": "http://localhost:3000" } },
});`}</CodeBlock>
      <SectionHeading>Browser</SectionHeading>
      <P>A plain form follows the redirect to the checkout:</P>
      <CodeBlock language="tsx" filename="src/Pricing.tsx">{`export function Pricing() {
  return (
    <form action="/checkout" method="post">
      <button type="submit">Buy</button>
    </form>
  );
}`}</CodeBlock>
      <Callout variant="danger" title="Do not import the SDK here">
        Whatever the browser bundle holds is public, and so is every variable that starts with `VITE_`.
      </Callout>
    </>
  );
}
