import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { inArray } from "drizzle-orm";
import {
  purchaseBillLinks,
  purchaseShipmentCharges,
} from "$lib/server/db/schema.js";
import { purchaseOrderEvents } from "$lib/server/finance/events.js";
import { ledgerEvents } from "$lib/server/ledger/events.js";
import { can } from "$lib/server/permissions.js";
import { eventStream } from "$lib/server/sse-stream.js";

export const GET: RequestHandler = ({ locals }) => {
  if (!can(locals, "purchaseOrders.read"))
    return new Response("Forbidden", { status: 403 });
  return eventStream([
    {
      emitter: purchaseOrderEvents,
      events: { "purchase-order-change": "purchase-order-change" },
    },
    {
      emitter: ledgerEvents,
      events: {
        "record-update": "purchase-bill-change",
        "record-deleted": "purchase-bill-change",
        "settlement-changed": "purchase-bill-change",
      },
      signalOnly: true,
      filter: (payload) => {
        // A deleted bill's FK may already be null. Refresh again to expose the
        // orphaned link instead of broadcasting any record information.
        if (typeof payload.id === "number") return true;
        const recordId = (payload.record as { id?: number } | undefined)?.id;
        const ids = recordId ? [recordId] : payload.recordIds;
        return (
          Array.isArray(ids) &&
          ids.length > 0 &&
          (!!db
            .select({ id: purchaseBillLinks.id })
            .from(purchaseBillLinks)
            .where(inArray(purchaseBillLinks.recordId, ids))
            .get() ||
            !!db
              .select({ id: purchaseShipmentCharges.id })
              .from(purchaseShipmentCharges)
              .where(inArray(purchaseShipmentCharges.recordId, ids))
              .get())
        );
      },
    },
  ]);
};
