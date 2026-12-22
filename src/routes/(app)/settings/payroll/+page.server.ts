import { error, fail } from "@sveltejs/kit";
import { db } from "$lib/server/db/client.js";
import { can, canAll } from "$lib/server/permissions.js";
import {
  installMalaysiaPayrollTemplate,
  readPayrollSetup,
  savePayrollItem,
  savePayrollMapping,
} from "$lib/server/application/payroll.js";
import type { Actions, PageServerLoad } from "./$types.js";

export const load: PageServerLoad = ({ locals, setHeaders }) => {
  setHeaders({ "Cache-Control": "private, no-store" });
  if (!canAll(locals, ["payroll.read", "payroll.settings"]))
    error(403, "You do not have permission to configure payroll.");
  const result = readPayrollSetup({ db, locals });
  if (!result.ok) error(403, result.reason);
  const { accounts, items, mappings, payees } = result.value;
  return {
    accounts,
    items,
    mappings,
    payees,
    canSeeSettings: can(locals, "settings.read"),
    canSeeBooks: can(locals, "reports.read"),
    canReadTax: can(locals, "tax.read"),
    canManageSettings: can(locals, "settings.manage"),
    canManageUsers: can(locals, "users.manage"),
  };
};

function respond(
  result: { ok: boolean; code?: string; reason?: string },
  message: string,
) {
  if (!result.ok)
    return fail(
      result.code === "FORBIDDEN"
        ? 403
        : result.code === "INVALID_INPUT"
          ? 400
          : 409,
      { error: result.reason },
    );
  return { message };
}
function optionalId(data: FormData, key: string) {
  const value = data.get(key);
  return value && value !== "none" ? Number(value) : null;
}

export const actions: Actions = {
  mapping: async ({ locals, request }) => {
    const data = await request.formData();
    const kind = String(data.get("kind") ?? "") || undefined;
    return respond(
      savePayrollMapping(
        { db, locals },
        {
          kind,
          label: kind === "salary" ? "Wages" : data.get("label"),
          expenseAccountId: optionalId(data, "expenseAccountId"),
          liabilityAccountId: Number(data.get("liabilityAccountId")),
          payeeContactId: optionalId(data, "payeeContactId"),
        },
      ),
      "Payroll accounts saved.",
    );
  },
  item: async ({ locals, request }) => {
    const data = await request.formData();
    return respond(
      savePayrollItem(
        { db, locals },
        {
          id: data.get("id") || undefined,
          name: data.get("name"),
          type: data.get("type"),
          requiredReview: data.has("requiredReview"),
          active: data.has("active"),
          expenseAccountId: optionalId(data, "expenseAccountId"),
          remittanceKey:
            data.get("remittanceKey") === "none"
              ? null
              : data.get("remittanceKey") || null,
        },
      ),
      "Pay item saved.",
    );
  },
  malaysia: ({ locals }) => {
    const result = installMalaysiaPayrollTemplate({ db, locals });
    return respond(
      result,
      result.ok && !result.value.added
        ? "Malaysia template already added."
        : "Malaysia template added. Assign its accounts and remittance groups before calculating payroll.",
    );
  },
};
