import { createElement } from "react";
import { BrandedEmail, EmailButton, type EmailBranding } from "./branding";

export interface RenewalReminderEmailProps {
  productName: string;
  tokenSymbol: string;
  amountLabel: string | null;
  chargeDate: string;
  portalUrl: string | null;
  branding: EmailBranding;
}

export function RenewalReminderEmail(props: RenewalReminderEmailProps) {
  return createElement(
    BrandedEmail,
    { branding: props.branding },
    createElement("h1", { style: { fontSize: 18 } }, `${props.productName} renews soon`),
    createElement(
      "p",
      null,
      `On ${props.chargeDate} we'll charge ${props.amountLabel ? `${props.amountLabel} for ` : ""}your ${props.productName} subscription. Make sure your wallet has enough ${props.tokenSymbol}, or cancel before then.`,
    ),
    props.portalUrl
      ? createElement(EmailButton, { href: props.portalUrl }, "Manage subscription")
      : null,
  );
}
