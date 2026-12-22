import type { Metadata } from "next";
import { List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Invoices" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Invoices"
        description="Every confirmed payment gets an invoice, renewals included. It has a page, a PDF and a receipt."
      />
      <SectionHeading>Before your first payment</SectionHeading>
      <P>
        Fill in **Settings, Business Profile**: legal name, support email, address, country, tax id, logo and the prefix of your
        numbers. Without a legal name and a support email the invoice is made but not mailed. An invoice keeps what was true when it was made, so later changes count for new ones only. Live and
        test invoices are numbered apart.
      </P>
      <SectionHeading>Where invoices are</SectionHeading>
      <List
        items={[
          "The customer gets a mail with a link, if the server can send mail and there is an address.",
          "The [customer portal](/customer-portal) lists them.",
          "In the dashboard they are with the payment, with the customer and under Invoices.",
          "Your server reads them with the API:",
        ]}
      />
      <Sample file="api/customers.ts#listCustomerInvoices" />
      <P>
        `hostedUrl`, `invoicePdfUrl` and `receiptPdfUrl` open without signing in. They hold a long random part, so treat
        them like the invoice itself.
      </P>
      <SectionHeading>Mail that did not arrive</SectionHeading>
      <P>
        `emailStatus` is `sent`, `pending`, `failed` or `skipped`. Skipped means that the server sends no mail, the mail
        is switched off, your legal name or support email is missing, or the customer has no address. You can send an invoice again from the dashboard, three times
        an hour.
      </P>
      <SectionHeading>Changes after the fact</SectionHeading>
      <P>
        An invoice is never changed. A [refund](/refunds) is recorded with the payment. Paylix makes no credit notes,
        so write one yourself where the law asks for it.
      </P>
    </>
  );
}
