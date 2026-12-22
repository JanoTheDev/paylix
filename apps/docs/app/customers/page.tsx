import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Customers and ids" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Customers and ids"
        description="A customer ties payments, subscriptions and invoices together. The id you choose decides how well that works."
      />
      <SectionHeading>Choosing the customer id</SectionHeading>
      <P>
        Pass your own id for the user as `customerId` when you create a checkout. Paylix makes the customer when they
        first pay and finds them again the next time. It is the id in events and lists.
      </P>
      <List
        items={[
          "**Use an id that never changes**, such as the primary key of your user.",
          "**Not an email address or a wallet.** Both change, and one person can have several.",
          "**Take it from the session on your server.** If the browser sends it, a visitor can pay under the name of somebody else and see what belongs to them.",
          "**Use the same id everywhere.** `user_1` and `User_1` are two customers.",
        ]}
      />
      <P>
        Without an id, for example with a payment link, Paylix makes one from the wallet. Test and live customers are
        separate, also with the same id.
      </P>
      <SectionHeading>Two ids</SectionHeading>
      <P>
        A customer has your `customerId` and a UUID from Paylix, `id`. Use yours: events carry it, and a new checkout
        knows only yours. Calls about one customer and the filters of lists take either.
      </P>
      <SectionHeading>Create one beforehand</SectionHeading>
      <P>
        Needed only for a gift, or to bring over a list. Give a name, an email address or a wallet. Paylix then makes the
        `customerId`, so keep the one in the answer.
      </P>
      <Sample file="api/customers.ts#createCustomer" />
      <SectionHeading>Delete and erase</SectionHeading>
      <Sample file="api/customers.ts#deleteCustomer" />
      <List
        items={[
          "**Delete** takes the customer out of lists and the portal. Payments and invoices stay. When they pay again they are back.",
          "**Erase**, with `erase` set to true, also removes the personal data and cannot be undone. It is refused while a subscription can still charge. What stays, because you have to show your books: issued invoices, payments and ended subscriptions with their wallet addresses and your metadata, past events with your `customerId`, and your blocklist.",
          "Neither stops a subscription. The answer lists the ones that go on.",
        ]}
      />
      <Callout title="A copy for the customer">
        An owner or admin can download everything Paylix holds about a customer from the customer page.
      </Callout>
    </>
  );
}
