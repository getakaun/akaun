import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import {
  canPurchaseAction,
  purchaseError,
  purchaseId,
} from "$lib/server/purchasing/http.js";
import { findOrder } from "$lib/server/purchasing/queries.js";
import { purchaseActionSchema } from "$lib/server/purchasing/schema.js";
import {
  changePurchaseOrder,
  deletePurchaseOrder,
  issuePurchaseOrder,
} from "$lib/server/purchasing/service.js";
import { fileStore } from "$lib/server/file-storage.js";

export const POST: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user || !can(locals, "purchaseOrders.read"))
    return json({ error: "Forbidden" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const version = typeof body?.version === "number" ? body.version : 0;
  const action = purchaseActionSchema.safeParse(body);
  if (!action.success)
    return json({ error: action.error.issues[0].message }, { status: 400 });
  if (!canPurchaseAction(locals, action.data.action))
    return json({ error: "Forbidden" }, { status: 403 });
  if (!Number.isSafeInteger(version) || version < 1)
    return json(
      { error: "Reload the purchase order and try again." },
      { status: 400 },
    );
  const id = purchaseId(params.id);
  if (
    action.data.action === "save" &&
    findOrder(db, id)?.status === "issued" &&
    !can(locals, "purchaseOrders.issue")
  ) {
    return json(
      {
        error:
          "Issuing and amending orders requires purchasing issue permission.",
      },
      { status: 403 },
    );
  }
  try {
    if (action.data.action === "issue")
      await issuePurchaseOrder(db, id, version, locals.user.id);
    else changePurchaseOrder(db, id, version, locals.user.id, action.data);
    return json({ id });
  } catch (error) {
    return purchaseError(error);
  }
};

export const DELETE: RequestHandler = async ({ locals, params, url }) => {
  if (
    !locals.user ||
    !can(locals, "purchaseOrders.delete") ||
    !can(locals, "purchaseOrders.read")
  ) {
    return json({ error: "Forbidden" }, { status: 403 });
  }
  try {
    const keys = deletePurchaseOrder(
      db,
      purchaseId(params.id),
      purchaseId(url.searchParams.get("version")),
      locals.user.id,
    );
    await Promise.allSettled(keys.map((key) => fileStore().delete(key)));
    return new Response(null, { status: 204 });
  } catch (error) {
    return purchaseError(error);
  }
};
