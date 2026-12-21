import { z } from "zod";
import type { PaymentSchedulePreset } from "$lib/sales/deposit-terms.js";
import type { LedgerDb } from "../ledger/types.js";
import { mainCurrencyCode } from "../currency/form.js";
import { getSetting, SETTING_KEYS, setSetting } from "../settings.js";
import { auditSettings, readSettings } from "../settings-audit.js";
import { advanceMilestoneShape } from "./schema.js";

const key = SETTING_KEYS.paymentSchedulePresets;
const fieldsSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a preset name.").max(120),
    milestones: z
      .array(
        z.object({
          ...advanceMilestoneShape,
          due: z.object({ kind: z.enum(["acceptance", "event"]) }),
        }),
      )
      .min(1, "Add at least one advance milestone."),
  })
  .superRefine(({ milestones }, ctx) => {
    const percentage = milestones.reduce(
      (total, row) => total + (row.kind === "percent" ? row.value : 0),
      0,
    );
    if (percentage > 10_000)
      ctx.addIssue({
        code: "custom",
        path: ["milestones"],
        message: "Milestone percentages cannot add up to more than 100%.",
      });
    else if (
      percentage === 10_000 &&
      milestones.some((row) => row.kind === "fixed")
    )
      ctx.addIssue({
        code: "custom",
        path: ["milestones"],
        message:
          "Leave room for fixed amounts by using less than 100% in percentage milestones.",
      });
  });

const storedPresets = z.array(
  fieldsSchema.safeExtend({
    id: z.uuid(),
    revision: z.number().int().positive().default(1),
    currency: z.string().length(3).nullable(),
  }),
);

export function paymentSchedulePresets(db: LedgerDb): PaymentSchedulePreset[] {
  const raw = getSetting(db, key);
  return raw ? storedPresets.parse(JSON.parse(raw)) : [];
}

type PresetChange =
  | { kind: "save"; id: string; name: string; milestones: unknown }
  | { kind: "remove"; id: string };

export function changePaymentSchedulePreset(
  db: LedgerDb,
  userId: number,
  change: PresetChange,
) {
  const fields = change.kind === "save" ? fieldsSchema.safeParse(change) : null;
  if (fields && !fields.success)
    return {
      ok: false,
      status: 400,
      error: fields.error.issues[0].message,
    } as const;

  return db.transaction(
    (tx) => {
      const presets = paymentSchedulePresets(tx);
      const index = presets.findIndex((preset) => preset.id === change.id);
      if (index === -1 && (change.id || change.kind === "remove"))
        return {
          ok: false,
          status: 404,
          error: "This payment schedule preset no longer exists.",
        } as const;

      let id = change.id;
      if (fields) {
        const { name, milestones } = fields.data;
        if (
          presets.some(
            (preset) =>
              preset.id !== id &&
              preset.name.toLowerCase() === name.toLowerCase(),
          )
        )
          return {
            ok: false,
            status: 400,
            error: "A payment schedule preset already uses that name.",
          } as const;
        const currency = milestones.some((row) => row.kind === "fixed")
          ? (presets[index]?.currency ?? mainCurrencyCode(tx))
          : null;
        id ||= crypto.randomUUID();
        const revision = (presets[index]?.revision ?? 0) + 1;
        const preset = { id, name, milestones, currency, revision };
        if (index === -1) presets.push(preset);
        else presets[index] = preset;
      } else {
        presets.splice(index, 1);
      }

      const before = readSettings(tx, [key]);
      setSetting(tx, key, JSON.stringify(presets));
      auditSettings(tx, userId, before, readSettings(tx, [key]));
      return { ok: true, id } as const;
    },
    { behavior: "immediate" },
  );
}
