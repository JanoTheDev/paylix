import { subscriptions } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { metadataSchema } from "@/lib/api-schemas/shared";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { parseWith, readJsonBody } from "../../_shared/http";
import { isUuid } from "../../_shared/pagination";
import { selectSubscriptions } from "../_select";

const notFound = () => apiError("not_found", "Subscription not found", 404);

export const GET = apiRoute<{ id: string }>({ allowKey: true }, async (_request, caller, { id }) => {
  if (!isUuid(id)) return notFound();
  const [row] = await selectSubscriptions(
    and(eq(subscriptions.id, id), orgScope(subscriptions, caller)),
  );
  return row ? NextResponse.json(row) : notFound();
});

const patchSchema = z.object({ metadata: metadataSchema });

export const PATCH = apiRoute<{ id: string }>({ allowKey: true }, async (request, caller, { id }) => {
  if (!isUuid(id)) return notFound();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(patchSchema, body.data);
  if (!parsed.ok) return parsed.response;
  const mine = and(eq(subscriptions.id, id), orgScope(subscriptions, caller));
  await db.update(subscriptions).set({ metadata: parsed.data.metadata }).where(mine);
  const [row] = await selectSubscriptions(mine);
  return row ? NextResponse.json({ subscription: row }) : notFound();
});
