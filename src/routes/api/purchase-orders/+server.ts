import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import { draftSchema } from "$lib/server/purchasing/schema.js";
import { createPurchaseOrder } from "$lib/server/purchasing/service.js";
import { purchaseError } from "$lib/server/purchasing/http.js";

export const POST: RequestHandler = async ({ locals, request }) => {
  if (
    !locals.user ||
    !can(locals, "purchaseOrders.create") ||
    !can(locals, "purchaseOrders.read")
  ) {
    return json({ error: "Forbidden" }, { status: 403 });
  }
  const draft = draftSchema.safeParse(await request.json().catch(() => null));
  if (!draft.success)
    return json({ error: draft.error.issues[0].message }, { status: 400 });
  try {
    return json(
      { id: createPurchaseOrder(db, locals.user.id, draft.data) },
      { status: 201 },
    );
  } catch (error) {
    return purchaseError(error);
  }
};
