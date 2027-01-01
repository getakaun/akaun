import { and, eq } from "drizzle-orm";
import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { purchaseOrderRevisions } from "$lib/server/db/schema.js";
import { can } from "$lib/server/permissions.js";
import { purchaseId } from "$lib/server/purchasing/http.js";

export const GET: RequestHandler = ({ locals, params, url }) => {
  if (!can(locals, "purchaseOrders.read"))
    return new Response("Forbidden", { status: 403 });
  const revision = db
    .select({
      number: purchaseOrderRevisions.number,
      pdf: purchaseOrderRevisions.pdf,
    })
    .from(purchaseOrderRevisions)
    .where(
      and(
        eq(purchaseOrderRevisions.orderId, purchaseId(params.id)),
        eq(purchaseOrderRevisions.revision, purchaseId(params.revision)),
      ),
    )
    .get();
  if (!revision) return new Response("Not found", { status: 404 });
  const mode = url.searchParams.has("download") ? "attachment" : "inline";
  const filename = revision.number.replace(/[^a-zA-Z0-9._-]/g, "_");
  return new Response(new Uint8Array(revision.pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${mode}; filename="${filename}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
