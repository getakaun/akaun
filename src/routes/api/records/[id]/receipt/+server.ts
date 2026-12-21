import type { RequestHandler } from "./$types.js";
import { z } from "zod";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import { getRecord } from "$lib/server/queries/ledger.js";
import {
  getPaymentReceipt,
  issuePaymentReceipt,
} from "$lib/server/application/payment-receipts.js";
import { renderPaymentReceipt } from "$lib/server/pdf/payment-receipt.js";
import { toResponse } from "$lib/server/application/http.js";
import { invalid } from "$lib/server/application/result.js";

export const GET: RequestHandler = async ({ locals, params, url }) => {
  if (!can(locals, "records.read"))
    return new Response("Forbidden", { status: 403 });
  const id = Number(params.id);
  const receipt = getPaymentReceipt(db, id);
  const record = getRecord(db, id);
  if (!receipt || !record)
    return new Response("Receipt not found", { status: 404 });
  const pdf = await renderPaymentReceipt(
    receipt.receiptNumber,
    receipt.issueDate,
    receipt.snapshot,
    record.voidedByRecordId !== null,
  );
  const filename = receipt.receiptNumber.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${url.searchParams.has("download") ? "attachment" : "inline"}; filename="${filename}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
};

const issueSchema = z.object({ method: z.string().trim().max(80).optional() });

export const POST: RequestHandler = async ({ params, request, locals }) => {
  const parsed = issueSchema.safeParse(await request.json().catch(() => null));
  return toResponse(
    parsed.success
      ? issuePaymentReceipt(
          { db, locals },
          Number(params.id),
          parsed.data.method,
        )
      : invalid(parsed.error),
    201,
  );
};
