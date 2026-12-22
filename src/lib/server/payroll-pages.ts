import {
  error,
  fail,
  redirect,
  type Actions,
  type RequestEvent,
} from "@sveltejs/kit";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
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
import type { payrollDocument } from "$lib/server/queries/payroll.js";

type Document = NonNullable<ReturnType<typeof payrollDocument>>;
type Setup = Extract<
  ReturnType<typeof readPayrollSetup>,
  { ok: true }
>["value"];
export type PayrollFormData =
  | {
      error?: string;
      preview?: Extract<
        ReturnType<typeof previewPayrollApproval>,
        { ok: true }
      >["value"];
      documentId?: number;
    }
  | null
  | undefined;
export type PayrollPageData = Setup & {
  mode: "list" | "create" | "detail";
  documents: Document[];
  selectedDocument: Document | null;
  editorDocument: Document | null;
  beforeId?: number;
};
type Event = Pick<RequestEvent, "locals" | "url" | "params" | "setHeaders">;
function setup(event: Event) {
  event.setHeaders({ "Cache-Control": "private, no-store" });
  const result = readPayrollSetup({ db, locals: event.locals });
  if (!result.ok) error(403, "You do not have permission to view payroll.");
  return result.value;
}
function documentFor(event: Event, id: number) {
  const result = readPayroll({ db, locals: event.locals }, id);
  if (!result.ok) {
    if (result.code === "FORBIDDEN") error(403, result.reason);
    redirect(303, "/payroll");
  }
  return result.value[0];
}
export function loadPayrollPage(event: Event): PayrollPageData {
  const values = setup(event);
  if (event.url.searchParams.has("document")) {
    const selected = documentFor(
      event,
      Number(event.url.searchParams.get("document")),
    );
    redirect(303, `/payroll/${selected.id}`);
  }
  const beforeId = event.url.searchParams.has("before")
    ? Number(event.url.searchParams.get("before"))
    : undefined;
  const result = readPayroll({ db, locals: event.locals }, undefined, beforeId);
  if (!result.ok) error(400, result.reason);
  const focusId = event.url.searchParams.get("payroll");
  const focused = focusId ? documentFor(event, Number(focusId)) : null;
  return {
    ...values,
    mode: "list",
    documents: result.value,
    selectedDocument: focused,
    editorDocument: null,
    beforeId,
  };
}
export function loadPayrollDetail(event: Event): PayrollPageData {
  const values = setup(event);
  const selected = documentFor(event, Number(event.params.id));
  return {
    ...values,
    mode: "detail",
    documents: [selected],
    selectedDocument: selected,
    editorDocument: selected.accrualRecordId ? null : selected,
  };
}
export function loadPayrollCreate(event: Event): PayrollPageData {
  const values = setup(event);
  if (!can(event.locals, "payroll.draft"))
    error(403, "You do not have permission to prepare payroll.");
  const replaces = event.url.searchParams.get("replaces");
  const source = replaces ? documentFor(event, Number(replaces)) : null;
  if (source && !source.voided) redirect(303, `/payroll/${source.id}`);
  return {
    ...values,
    mode: "create",
    documents: [],
    selectedDocument: null,
    editorDocument: source,
  };
}

export const payrollActions: Actions = {
  save: async ({ locals, request }) => {
    const data = await request.formData();
    const parsed = parseJson(data.get("payload"));
    if (!parsed.ok) return fail(400, { error: parsed.reason });
    const result = savePayrollDraft({ db, locals }, parsed.value);
    if (!result.ok) return respond(result);
    redirect(303, `/payroll/${result.value.id}`);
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
      "/payroll?view=setup",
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
      `/payroll/${Number(data.get("documentId"))}`,
    );
  },
  pay: async ({ locals, request }) => {
    const data = await request.formData();
    const parsed = parseJson(data.get("payload"));
    if (!parsed.ok) return fail(400, { error: parsed.reason });
    const returnId = Number(data.get("returnDocumentId"));
    return respond(
      recordPayrollPayment({ db, locals }, parsed.value),
      Number.isSafeInteger(returnId) && returnId > 0
        ? `/payroll?view=payments&payroll=${returnId}`
        : "/payroll?view=payments",
    );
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
      `/payroll/${Number(data.get("documentId"))}`,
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
      `/payroll/${Number(data.get("documentId"))}`,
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
function respond(
  result: { ok: boolean; reason?: string; code?: string },
  destination = "/payroll",
) {
  if (!result.ok)
    return fail(
      result.code === "FORBIDDEN"
        ? 403
        : result.code === "INVALID_INPUT"
          ? 400
          : 409,
      { error: result.reason ?? "Payroll action refused." },
    );
  redirect(303, destination);
}
