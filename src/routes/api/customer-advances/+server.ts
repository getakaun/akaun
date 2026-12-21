import type { RequestHandler } from "./$types.js";
import { z } from "zod";
import { db } from "$lib/server/db/client.js";
import {
  advanceActionSchema,
  readQuoteAdvanceTotals,
  runAdvanceAction,
} from "$lib/server/application/customer-advances.js";
import { toResponse } from "$lib/server/application/http.js";
import { invalid } from "$lib/server/application/result.js";

const quoteId = z.coerce.number().int().positive();

export const GET: RequestHandler = ({ locals, url }) => {
  const parsed = quoteId.safeParse(url.searchParams.get("quoteId"));
  return toResponse(
    parsed.success
      ? readQuoteAdvanceTotals({ db, locals }, parsed.data)
      : invalid(parsed.error),
  );
};

export const POST: RequestHandler = async ({ locals, request }) => {
  const parsed = advanceActionSchema.safeParse(
    await request.json().catch(() => null),
  );
  return toResponse(
    parsed.success
      ? runAdvanceAction({ db, locals }, parsed.data)
      : invalid(parsed.error),
  );
};
