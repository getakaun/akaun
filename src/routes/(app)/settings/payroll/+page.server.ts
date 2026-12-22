import { error, fail } from "@sveltejs/kit";
import { db } from "$lib/server/db/client.js";
import { can, canAll } from "$lib/server/permissions.js";
import {
  readPayrollSetup,
  savePayrollSetup,
} from "$lib/server/application/payroll.js";
import type { Actions, PageServerLoad } from "./$types.js";

export const load: PageServerLoad = ({ locals, setHeaders }) => {
  setHeaders({ "Cache-Control": "private, no-store" });
  if (!canAll(locals, ["payroll.read", "payroll.settings"]))
    error(403, "You do not have permission to configure payroll.");
  const result = readPayrollSetup({ db, locals });
  if (!result.ok) error(403, result.reason);
  const { accounts, items, mappings, payees, revision, country, statutory } =
    result.value;
  return {
    accounts,
    items,
    mappings,
    payees,
    revision,
    country,
    statutory,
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
export const actions: Actions = {
  // The page's one Save: everything the user changed, staged in the browser,
  // arrives as one JSON document and is written in one transaction.
  save: async ({ locals, request }) => {
    const data = await request.formData();
    let setup: unknown;
    try {
      setup = JSON.parse(String(data.get("setup") ?? ""));
    } catch {
      return fail(400, { error: "The payroll settings could not be read." });
    }
    return respond(
      savePayrollSetup({ db, locals }, setup),
      "Payroll settings saved",
    );
  },
};
