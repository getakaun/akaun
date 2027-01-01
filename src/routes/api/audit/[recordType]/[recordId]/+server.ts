import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import {
  AUDIT_PERMISSION,
  getAuditTrail,
  isRecordType,
} from "$lib/server/audit.js";
import { can } from "$lib/server/permissions.js";

export const GET: RequestHandler = ({ locals, params }) => {
  const recordType = params.recordType;
  if (!isRecordType(recordType))
    return Response.json({ error: "Unknown record type" }, { status: 400 });
  if (!can(locals, AUDIT_PERMISSION[recordType]))
    return new Response("Forbidden", { status: 403 });
  if (recordType === "fixed_asset" && !can(locals, "accounts.read"))
    return new Response("Forbidden", { status: 403 });

  // Text, because some kinds have text ids (an OAuth grant, an import job).
  const recordId = params.recordId.trim();
  if (!recordId || recordId.length > 200)
    return Response.json({ error: "Invalid record id" }, { status: 400 });

  const trail = getAuditTrail(db, recordType, recordId);
  if (recordType === "purchase_order" && !can(locals, "records.read")) {
    const privateFields = new Set([
      "linkedBill",
      "unlinkedBill",
      "paymentException",
      "linkedCharge",
      "unlinkedCharge",
    ]);
    return Response.json(
      trail.map((entry) => ({
        ...entry,
        changes:
          entry.changes?.filter((change) => !privateFields.has(change.field)) ??
          null,
      })),
    );
  }
  return Response.json(trail);
};
