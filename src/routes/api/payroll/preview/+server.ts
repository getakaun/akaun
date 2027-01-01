import type { RequestHandler } from "./$types.js";
import { toResponse } from "$lib/server/application/http.js";
import { previewPayrollDraft } from "$lib/server/application/payroll.js";
import { db } from "$lib/server/db/client.js";

export const POST: RequestHandler = async ({ locals, request, setHeaders }) => {
  setHeaders({ "Cache-Control": "private, no-store" });
  let draft: unknown;
  try {
    const body = await request.text();
    if (body.length > 100_000)
      return Response.json(
        { error: "Invalid payroll draft." },
        { status: 400 },
      );
    draft = JSON.parse(body);
  } catch {
    return Response.json({ error: "Invalid payroll draft." }, { status: 400 });
  }
  return toResponse(previewPayrollDraft({ db, locals }, draft));
};
