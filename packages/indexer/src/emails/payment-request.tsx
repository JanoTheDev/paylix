import { createElement } from "react";
import { BrandedEmail, EmailButton, type EmailBranding } from "./branding";

export interface PaymentRequestEmailProps {
  title: string;
  /** Made in test mode, where no real money moves. */
  test: boolean;
  recipientName: string | null;
  lines: string[];
  taxLabel: string | null;
  amountLabel: string;
  dueDate: string | null;
  note: string | null;
  url: string;
  branding: EmailBranding;
}

export function PaymentRequestEmail(props: PaymentRequestEmailProps) {
  const { recipientName, lines, taxLabel, amountLabel, dueDate, note } = props;
  return createElement(
    BrandedEmail,
    { branding: props.branding },
    createElement("h1", { style: { fontSize: 18 } }, props.title),
    props.test
      ? createElement("p", null, "This is a test. You do not owe anything and no real money is used.")
      : null,
    recipientName ? createElement("p", null, `Hello ${recipientName},`) : null,
    createElement("p", null, "This bill is for:"),
    createElement(
      "ul",
      { style: { paddingLeft: 20 } },
      ...lines.map((line, i) => createElement("li", { key: i }, line)),
      taxLabel ? createElement("li", { key: "tax" }, taxLabel) : null,
    ),
    createElement(
      "p",
      null,
      createElement("strong", null, `Total: ${amountLabel}`),
      dueDate ? createElement("span", null, `, due on ${dueDate}`) : null,
    ),
    note ? createElement("p", { style: { whiteSpace: "pre-line" } }, note) : null,
    createElement(EmailButton, { href: props.url }, "See the bill and pay"),
  );
}
