import type { PageServerLoad } from "./$types.js";
import { loadImportPage } from "$lib/server/loaders/import.js";

import { db } from "$lib/server/db/client.js";
import { canPurchaseAction, purchaseId } from "$lib/server/purchasing/http.js";
import { findOrder, revisionsFor } from "$lib/server/purchasing/queries.js";

export const load: PageServerLoad = async ({ locals, url }) => {
  const data = await loadImportPage(locals);
  const id = purchaseId(url.searchParams.get("purchaseOrder"));
  const order =
    id && canPurchaseAction(locals, "link-bill") ? findOrder(db, id) : null;
  const revision =
    order && order.status !== "cancelled"
      ? revisionsFor(db, order.id)[0]
      : null;
  return {
    ...data,
    purchaseOrder:
      order && revision ? { id: order.id, number: revision.number } : null,
  };
};
