import { createElement } from "react";
import { BrandedEmail, EMPTY_BRANDING, EmailButton, type EmailBranding } from "./branding";

export interface TrialEndingSoonEmailProps {
  productName: string;
  daysLeft: string;
  tokenSymbol: string;
  portalUrl: string | null;
  amountLabel: string;
  firstChargeDate: string;
  branding?: EmailBranding;
}

export function TrialEndingSoonEmail(props: TrialEndingSoonEmailProps) {
  return createElement(
    BrandedEmail,
    { branding: props.branding ?? EMPTY_BRANDING },
    createElement("h1", { style: { fontSize: 18 } }, "Your trial ends soon"),
    createElement(
      "p",
      null,
      `Your trial of ${props.productName} ends in ${props.daysLeft}. On ${props.firstChargeDate} we'll automatically charge ${props.amountLabel}.`,
    ),
    createElement(
      "p",
      { style: { color: "#6b7280", fontSize: 13 } },
      `Make sure your wallet has enough ${props.tokenSymbol}, or cancel before the trial ends to avoid the charge.`,
    ),
    props.portalUrl
      ? createElement(EmailButton, { href: props.portalUrl }, "Manage subscription")
      : null,
  );
}
