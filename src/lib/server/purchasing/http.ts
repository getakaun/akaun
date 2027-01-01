import { json } from "@sveltejs/kit";
import { can } from "../permissions.js";
import type { LeafPermission } from "$lib/permissions/catalog.js";
import { PurchaseRefusal } from "./service.js";
import type { PurchaseAction } from "./schema.js";

const permissions: Record<PurchaseAction["action"], LeafPermission> = {
  save: "purchaseOrders.update",
  "discard-amendment": "purchaseOrders.issue",
  issue: "purchaseOrders.issue",
  send: "purchaseOrders.issue",
  close: "purchaseOrders.issue",
  cancel: "purchaseOrders.issue",
  receive: "purchaseOrders.receive",
  "reverse-receipt": "purchaseOrders.receive",
  "link-bill": "purchaseOrders.match",
  "unlink-bill": "purchaseOrders.clear",
  "clear-bill": "purchaseOrders.clear",
  "link-charge": "purchaseOrders.match",
  "unlink-charge": "purchaseOrders.match",
};

export function canPurchaseAction(
  locals: App.Locals,
  action: PurchaseAction["action"],
) {
  return (
    can(locals, "purchaseOrders.read") &&
    can(locals, permissions[action]) &&
    (![
      "link-bill",
      "unlink-bill",
      "clear-bill",
      "link-charge",
      "unlink-charge",
    ].includes(action) ||
      can(locals, "records.read"))
  );
}

export function purchaseError(error: unknown) {
  if (error instanceof PurchaseRefusal)
    return json({ error: error.message }, { status: error.status });
  throw error;
}

export function purchaseId(value: string | null) {
  const id = value && /^[1-9][0-9]*$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(id) ? id : 0;
}
