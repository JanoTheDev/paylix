import { createElement } from "react";
import { BrandedEmail, EMPTY_BRANDING, EmailButton, type EmailBranding } from "./branding";

export interface PastDueReminderEmailProps {
  productName: string;
  tokenSymbol: string;
  amountLabel: string | null;
  fixUrl: string | null;
  branding?: EmailBranding;
}

export function PastDueReminderEmail(props: PastDueReminderEmailProps) {
  return createElement(
    BrandedEmail,
    { branding: props.branding ?? EMPTY_BRANDING },
    createElement("h1", { style: { fontSize: 18 } }, `Action required: ${props.productName} payment failed`),
    createElement(
      "p",
      null,
      `We couldn't collect ${props.amountLabel ?? "the payment"} for your ${props.productName} subscription. Please make sure your wallet holds enough ${props.tokenSymbol}. We will try again, and your subscription ends if the payment keeps failing.`,
    ),
    props.fixUrl ? createElement(EmailButton, { href: props.fixUrl }, "Fix payment") : null,
  );
}
