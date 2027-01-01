import { randomUUID } from "node:crypto";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { fileStore, storedNamePart } from "$lib/server/file-storage.js";
import { can } from "$lib/server/permissions.js";
import { purchaseError, purchaseId } from "$lib/server/purchasing/http.js";
import { findOrder } from "$lib/server/purchasing/queries.js";
import { evidenceSchema } from "$lib/server/purchasing/schema.js";
import { addPurchaseEvidence } from "$lib/server/purchasing/service.js";
import { sniffAllowedType } from "$lib/server/storage/file-type.js";

export const POST: RequestHandler = async ({ locals, params, request }) => {
  if (
    !locals.user ||
    !can(locals, "purchaseOrders.read") ||
    !can(locals, "purchaseOrders.update")
  ) {
    return json({ error: "Forbidden" }, { status: 403 });
  }
  const id = purchaseId(params.id);
  if (!findOrder(db, id))
    return json({ error: "Purchase order not found." }, { status: 404 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const entry = evidenceSchema.safeParse({
    kind: form?.get("kind"),
    shipment: form?.get("shipment") ?? "",
  });
  if (
    !entry.success ||
    !(file instanceof File) ||
    file.size < 1 ||
    file.size > 10 * 1024 * 1024
  ) {
    return json(
      { error: "Choose a document type and a file up to 10 MB." },
      { status: 400 },
    );
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = sniffAllowedType(bytes);
  if (!type)
    return json({ error: "Choose a PDF, JPEG or PNG file." }, { status: 400 });
  const storageKey = `purchase-orders/${id}/${randomUUID()}.${type}`;
  const store = fileStore();
  try {
    await store.put(storageKey, bytes);
    addPurchaseEvidence(db, id, locals.user.id, {
      ...entry.data,
      storageKey,
      filename: storedNamePart(file.name),
    });
    return json({ id }, { status: 201 });
  } catch (error) {
    await store.delete(storageKey).catch(() => {});
    return purchaseError(error);
  }
};
