import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Frameworks" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Frameworks"
        description="The same three pieces everywhere: a client on the server, a route that creates a checkout, and a route that receives webhooks."
      />
      <List
        items={[
          "[Next.js with the App Router](/frameworks/nextjs-app-router)",
          "[Next.js with the Pages Router](/frameworks/nextjs-pages-router)",
          "[React with Vite](/frameworks/react-vite) and a server of your own",
          "[SvelteKit](/frameworks/sveltekit)",
          "[Nuxt](/frameworks/nuxt)",
          "[Remix](/frameworks/remix)",
          "[Express and Fastify](/frameworks/express)",
        ]}
      />
      <SectionHeading>Something else</SectionHeading>
      <P>
        Any server that can send JSON works. Call the [API](/sdk-reference) directly, and copy the
        [signature check](/webhook-verification) for Python, Go or Ruby.
      </P>
      <SectionHeading>Rules for all of them</SectionHeading>
      <List
        items={[
          "The key stays on the server.",
          "The customer id comes from the session, not from the request.",
          "The webhook route reads the raw body.",
        ]}
      />
    </>
  );
}
