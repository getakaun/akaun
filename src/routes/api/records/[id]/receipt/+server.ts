import type { RequestHandler } from "./$types.js";
import { z } from "zod";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import { issuePaymentReceipt } from "$lib/server/application/payment-receipts.js";
import {
  issuedPaymentReceiptPdf,
  receiptPdfResponse,
} from "$lib/server/pdf/payment-receipt.js";
import { toResponse } from "$lib/server/application/http.js";
import { invalid } from "$lib/server/application/result.js";

export const GET: RequestHandler = async ({ locals, params, url }) => {
  if (!can(locals, "records.read"))
    return new Response("Forbidden", { status: 403 });
  const file = await issuedPaymentReceiptPdf(db, Number(params.id));
  return file
    ? receiptPdfResponse(file, url.searchParams.has("download"))
    : new Response("Receipt not found", { status: 404 });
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
