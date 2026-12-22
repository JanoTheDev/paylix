import { extendTrialSchema } from "@/lib/api-schemas/subscriptions";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { extendTrial } from "@/lib/subscription-actions";
import { parseWith } from "../../../_shared/http";
import { merchantAction } from "../../_action";

/** Adds days to a trial, as long as the customer's signature lasts. */
export const POST = merchantAction(
  { roles: PRIVILEGED_ROLES },
  async (access, id, body) => {
    const parsed = parseWith(extendTrialSchema, body);
    return parsed.ok ? extendTrial(access, id, parsed.data.days) : parsed.response;
  },
  ({ sub }) => ({ success: true, trialEndsAt: sub.trialEndsAt }),
);
