import { error, fail, redirect } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import {
  readPayroll,
  readPayrollSetup,
  savePayrollDraft,
  savePayrollMapping,
  previewPayrollApproval,
  approvePayroll,
  recordPayrollPayment,
  voidPayroll,
  reversePayrollPayment,
} from "$lib/server/application/payroll.js";

export const load: PageServerLoad = ({ locals, setHeaders, url }) => {
  setHeaders({ "Cache-Control": "private, no-store" });
  const context = { db, locals };
  const beforeId = url.searchParams.has("before")
    ? Number(url.searchParams.get("before"))
    : undefined;
  const selectedId = url.searchParams.has("document")
    ? Number(url.searchParams.get("document"))
    : undefined;
  const setup = readPayrollSetup(context),
    documents = readPayroll(context, undefined, beforeId);
  if (!setup.ok || !documents.ok)
    error(403, "You do not have permission to view payroll.");
  const selected =
    selectedId === undefined ? null : readPayroll(context, selectedId);
  if (selected && !selected.ok)
    error(selected.code === "NOT_FOUND" ? 404 : 400, selected.reason);
  return {
    ...setup.value,
    documents: documents.value,
    selectedDocument: selected?.ok ? selected.value[0] : null,
    beforeId,
  };
};

export const actions: Actions = {
  save: async ({ locals, request }) => {
    const data = await request.formData();
    const parsed = parseJson(data.get("payload"));
    if (!parsed.ok) return fail(400, { error: parsed.reason });
    return respond(savePayrollDraft({ db, locals }, parsed.value));
  },
  mapping: async ({ locals, request }) => {
    const data = await request.formData();
    return respond(
      savePayrollMapping(
        { db, locals },
        {
          kind: String(data.get("kind")),
          expenseAccountId: Number(data.get("expenseAccountId")) || null,
          liabilityAccountId: Number(data.get("liabilityAccountId")),
          payeeContactId: Number(data.get("payeeContactId")) || null,
        },
      ),
    );
  },
  preview: async ({ locals, request }) => {
    const data = await request.formData();
    const result = previewPayrollApproval(
      { db, locals },
      Number(data.get("documentId")),
    );
    if (!result.ok)
      return fail(result.code === "FORBIDDEN" ? 403 : 409, {
        error: result.reason,
      });
    return {
      preview: result.value,
      documentId: Number(data.get("documentId")),
    };
  },
  approve: async ({ locals, request }) => {
    const data = await request.formData();
    return respond(
      approvePayroll(
        { db, locals },
        {
          documentId: Number(data.get("documentId")),
          expectedVersion: String(data.get("expectedVersion")),
          fingerprint: String(data.get("fingerprint")),
          reviewed: data.get("reviewed") === "on",
        },
      ),
    );
  },
  pay: async ({ locals, request }) => {
    const data = await request.formData();
    const parsed = parseJson(data.get("payload"));
    if (!parsed.ok) return fail(400, { error: parsed.reason });
    return respond(recordPayrollPayment({ db, locals }, parsed.value));
  },
  void: async ({ locals, request }) => {
    const data = await request.formData();
    return respond(
      voidPayroll(
        { db, locals },
        {
          documentId: Number(data.get("documentId")),
          expectedVersion: String(data.get("expectedVersion")),
          reason: String(data.get("reason")),
        },
      ),
    );
  },
  reverse: async ({ locals, request }) => {
    const data = await request.formData();
    return respond(
      reversePayrollPayment(
        { db, locals },
        {
          recordId: Number(data.get("recordId")),
          reason: String(data.get("reason")),
        },
      ),
    );
  },
};
function parseJson(
  value: FormDataEntryValue | null,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (typeof value !== "string" || value.length > 50_000)
    return { ok: false, reason: "Invalid payroll form." };
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    return { ok: false, reason: "Invalid payroll form." };
  }
}
function respond(result: { ok: boolean; reason?: string; code?: string }) {
  if (!result.ok)
    return fail(
      result.code === "FORBIDDEN"
        ? 403
        : result.code === "INVALID_INPUT"
          ? 400
          : 409,
      { error: result.reason ?? "Payroll action refused." },
    );
  redirect(303, "/payroll");
}
