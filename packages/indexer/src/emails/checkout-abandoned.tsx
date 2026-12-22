import { createElement } from "react";
import { BrandedEmail, EMPTY_BRANDING, EmailButton, type EmailBranding } from "./branding";

export interface CheckoutAbandonedEmailProps {
  productName: string;
  restartUrl: string;
  branding?: EmailBranding;
}

export function CheckoutAbandonedEmail(props: CheckoutAbandonedEmailProps) {
  return createElement(
    BrandedEmail,
    { branding: props.branding ?? EMPTY_BRANDING },
    createElement("h1", { style: { fontSize: 18 } }, "Still interested?"),
    createElement(
      "p",
      null,
      `You left your ${props.productName} checkout before finishing. Your session is saved — pick up where you left off:`,
    ),
    createElement(EmailButton, { href: props.restartUrl }, "Resume checkout"),
  );
}
