import { z } from "zod/v4";
import { dateSchema, uuidSchema } from "./shared";

export const addBlocklistEntrySchema = z.object({
  type: z.enum(["wallet", "email", "country"]),
  value: z.string().min(1).max(256),
  reason: z.string().max(256).optional(),
});

export const blocklistEntrySchema = z.object({
  id: uuidSchema,
  type: z.enum(["wallet", "email", "country"]),
  value: z.string(),
  reason: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: dateSchema,
});
