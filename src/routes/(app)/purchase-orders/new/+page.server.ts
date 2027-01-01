import { redirect } from "@sveltejs/kit";
import { can } from "$lib/server/permissions.js";
import type { PageServerLoad } from "./$types.js";

export const load: PageServerLoad = ({ locals }) => {
  if (
    !can(locals, "purchaseOrders.create") ||
    !can(locals, "purchaseOrders.read")
  )
    redirect(302, "/purchase-orders");
};
