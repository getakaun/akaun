import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import {
  advanceActionSchema,
  runAdvanceAction,
} from "$lib/server/application/customer-advances.js";
import { toResponse } from "$lib/server/application/http.js";
import { invalid } from "$lib/server/application/result.js";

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
