import { redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import { today } from "$lib/server/date.js";
import { listPurchaseOrders } from "$lib/server/purchasing/queries.js";

export const load: PageServerLoad = ({ locals, depends }) => {
  if (!can(locals, "purchaseOrders.read")) redirect(302, "/dashboard");
  depends("akaun:purchase-orders");
  return {
    orders: listPurchaseOrders(db, today()),
    canCreate: can(locals, "purchaseOrders.create"),
  };
};
