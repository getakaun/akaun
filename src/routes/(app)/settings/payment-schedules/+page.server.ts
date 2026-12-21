import { error, fail } from "@sveltejs/kit";
import { db } from "$lib/server/db/client.js";
import { mainCurrencyCode } from "$lib/server/currency/form.js";
import { can } from "$lib/server/permissions.js";
import {
  changePaymentSchedulePreset,
  paymentSchedulePresets,
} from "$lib/server/sales/payment-schedule-presets.js";
import type { Actions, PageServerLoad } from "./$types.js";

export const load: PageServerLoad = ({ locals }) => {
  if (!can(locals, "settings.manage")) error(403);
  return {
    presets: paymentSchedulePresets(db),
    currency: mainCurrencyCode(db),
    canSeeSettings: can(locals, "settings.read"),
    canReadTax: can(locals, "tax.read"),
    canSeeBooks: can(locals, "reports.read"),
    canManageUsers: can(locals, "users.manage"),
  };
};

export const actions: Actions = {
  save: async ({ locals, request }) => {
    if (!can(locals, "settings.manage")) error(403);
    const form = await request.formData();
    let milestones: unknown;
    try {
      milestones = JSON.parse(String(form.get("milestones") ?? "[]"));
    } catch {
      return fail(400, { error: "Invalid advance milestones." });
    }
    const result = changePaymentSchedulePreset(db, locals.user!.id, {
      kind: "save",
      id: String(form.get("id") ?? ""),
      name: String(form.get("name") ?? ""),
      milestones,
    });
    if (!result.ok) return fail(result.status, { error: result.error });
    return { savedId: result.id };
  },
  remove: async ({ locals, request }) => {
    if (!can(locals, "settings.manage")) error(403);
    const form = await request.formData();
    const result = changePaymentSchedulePreset(db, locals.user!.id, {
      kind: "remove",
      id: String(form.get("id") ?? ""),
    });
    if (!result.ok) return fail(result.status, { error: result.error });
    return { removed: true };
  },
};
