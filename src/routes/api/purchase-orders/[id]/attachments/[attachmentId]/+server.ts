import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { fileStore } from "$lib/server/file-storage.js";
import { can } from "$lib/server/permissions.js";
import { purchaseError, purchaseId } from "$lib/server/purchasing/http.js";
import { attachmentFor } from "$lib/server/purchasing/queries.js";
import { removeDraftEvidence } from "$lib/server/purchasing/service.js";
import { storedFileResponse } from "$lib/server/stored-file-response.js";

export const GET: RequestHandler = ({ locals, params, request, url }) => {
  if (!can(locals, "purchaseOrders.read"))
    return new Response("Forbidden", { status: 403 });
  const attachment = attachmentFor(
    db,
    purchaseId(params.id),
    purchaseId(params.attachmentId),
  );
  if (!attachment) return new Response("Not found", { status: 404 });
  return storedFileResponse(
    fileStore(),
    request,
    attachment.storageKey,
    attachment.filename,
    { download: url.searchParams.has("download") },
  );
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
  if (
    !locals.user ||
    !can(locals, "purchaseOrders.read") ||
    !can(locals, "purchaseOrders.update")
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    const key = removeDraftEvidence(
      db,
      purchaseId(params.id),
      purchaseId(params.attachmentId),
      locals.user.id,
    );
    await fileStore()
      .delete(key)
      .catch(() => {});
    return new Response(null, { status: 204 });
  } catch (error) {
    return purchaseError(error);
  }
};
