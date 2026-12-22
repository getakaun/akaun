import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import { payrollPdfResponse } from "$lib/server/pdf/payroll.js";

export const GET: RequestHandler = async ({ params, locals }) => {
  if (!can(locals, "payroll.read"))
    return new Response("Forbidden", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  return payrollPdfResponse({ db, locals }, Number(params.id));
};
