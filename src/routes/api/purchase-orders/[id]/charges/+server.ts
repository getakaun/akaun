import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { canPurchaseAction, purchaseId } from "$lib/server/purchasing/http.js";
import { chargeCandidates, findOrder } from "$lib/server/purchasing/queries.js";

export const GET: RequestHandler = ({ locals, params, url }) => {
  if (!canPurchaseAction(locals, "link-charge"))
    return new Response("Forbidden", { status: 403 });
  const order = findOrder(db, purchaseId(params.id));
  if (!order?.issuedRevision || order.status === "cancelled")
    return new Response("Not found", { status: 404 });
  return Response.json(
    chargeCandidates(
      db,
      url.searchParams.get("search")?.trim().slice(0, 150) ?? "",
    ),
  );
};
