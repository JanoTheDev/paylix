import { rescheduleSchema } from "@/lib/api-schemas/subscriptions";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { reschedule } from "@/lib/subscription-actions";
import { parseWith } from "../../../_shared/http";
import { merchantAction } from "../../_action";

/** Moves the next charge to another date. */
export const POST = merchantAction(
  { roles: PRIVILEGED_ROLES },
  async (access, id, body) => {
    const parsed = parseWith(rescheduleSchema, body);
    return parsed.ok
      ? reschedule(access, id, new Date(parsed.data.nextChargeDate))
      : parsed.response;
  },
  ({ sub }) => ({ success: true, nextChargeDate: sub.nextChargeDate }),
);
