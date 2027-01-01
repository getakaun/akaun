import type { RequestHandler } from "./$types.js";
import { Role } from "$lib/enums.js";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import { listContacts } from "$lib/server/queries/contacts.js";

export const GET: RequestHandler = ({ locals, url }) => {
  if (
    !can(locals, "purchaseOrders.read") ||
    (!can(locals, "purchaseOrders.create") &&
      !can(locals, "purchaseOrders.update"))
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  const search = url.searchParams.get("search")?.trim().slice(0, 150);
  const suppliers = listContacts(db, {
    role: Role.Supplier,
    search,
    limit: 50,
  });
  return Response.json(
    suppliers.map(({ id, legalName }) => ({ id, legalName })),
  );
};
