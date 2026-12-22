import { createElement } from "react";
import { BrandedEmail, EMPTY_BRANDING, EmailButton, type EmailBranding } from "./branding";

export type TrialConversionFailureReason =
  | "insufficient_balance"
  | "allowance_revoked"
  | "permit_expired"
  | "nonce_drift"
  | "intent_schema_outdated"
  | "unknown";

export interface TrialConversionFailedEmailProps {
  productName: string;
  reason: TrialConversionFailureReason;
  restartUrl: string | null;
  tokenSymbol: string;
  branding?: EmailBranding;
}

const REASON_COPY: Record<TrialConversionFailureReason, string> = {
  insufficient_balance:
    "your wallet didn't have enough TOKEN when we tried to process the first charge",
  allowance_revoked:
    "the TOKEN allowance on your wallet was revoked before the trial ended",
  permit_expired:
    "the authorization signature expired before we could process the first charge",
  nonce_drift:
    "another transaction on your wallet invalidated the trial's signature",
  intent_schema_outdated:
    "the subscription authorization you signed is no longer valid and has to be signed again",
  unknown: "an unexpected error occurred processing the first charge",
};

export function TrialConversionFailedEmail(props: TrialConversionFailedEmailProps) {
  return createElement(
    BrandedEmail,
    { branding: props.branding ?? EMPTY_BRANDING },
    createElement(
      "h1",
      { style: { fontSize: 18 } },
      "We couldn't start your subscription",
    ),
    createElement(
      "p",
      null,
      `Your trial of ${props.productName} ended, but we couldn't process the first charge — ${REASON_COPY[props.reason].replace("TOKEN", props.tokenSymbol)}.`,
    ),
    props.restartUrl
      ? createElement(EmailButton, { href: props.restartUrl }, "Restart subscription")
      : null,
  );
}

export function toFailureReason(reason: string | undefined): TrialConversionFailureReason {
  return reason && Object.hasOwn(REASON_COPY, reason)
    ? (reason as TrialConversionFailureReason)
    : "unknown";
}
