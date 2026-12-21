import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import {
  advanceFromLineSchema,
  createAdvanceFromLine,
} from "$lib/server/application/reconciliation.js";
import { toResponse } from "$lib/server/application/http.js";
import { invalid } from "$lib/server/application/result.js";

export const POST: RequestHandler = async ({ locals, params, request }) => {
  const parsed = advanceFromLineSchema.safeParse(
    await request.json().catch(() => null),
  );
  return toResponse(
    parsed.success
      ? createAdvanceFromLine(
          { db, locals },
          Number(params.lineId),
          parsed.data,
        )
      : invalid(parsed.error),
    201,
  );
};
