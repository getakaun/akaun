import { redirect } from "@sveltejs/kit";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import {
  billCandidates,
  findOrder,
  purchaseOrderDetail,
} from "$lib/server/purchasing/queries.js";
import { canPurchaseAction, purchaseId } from "$lib/server/purchasing/http.js";
import type { PageServerLoad } from "./$types.js";

export const load: PageServerLoad = ({ locals, params, depends, url }) => {
  if (!can(locals, "purchaseOrders.read")) redirect(302, "/dashboard");
  const order = findOrder(db, purchaseId(params.id));
  if (!order) redirect(302, "/purchase-orders");
  depends("akaun:purchase-orders");
  const canMatch = canPurchaseAction(locals, "link-bill");
  const importBill = purchaseId(url.searchParams.get("bill"));
  return {
    order: purchaseOrderDetail(db, order, can(locals, "records.read")),
    candidates:
      canMatch && order.issuedRevision && order.status !== "cancelled"
        ? billCandidates(db, order, { preferredId: importBill })
        : [],
    importBill,
    perms: {
      update: canPurchaseAction(locals, "save"),
      issue: canPurchaseAction(locals, "issue"),
      receive: canPurchaseAction(locals, "receive"),
      match: canMatch,
      clear: canPurchaseAction(locals, "clear-bill"),
      delete: can(locals, "purchaseOrders.delete"),
      import:
        canMatch &&
        can(locals, "import.read") &&
        can(locals, "import.confirm") &&
        can(locals, "import.create"),
    },
  };
};
