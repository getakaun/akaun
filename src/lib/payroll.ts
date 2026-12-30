import { z } from "zod";

export const PAY_ITEM_TYPES = ["earning", "deduction", "contribution"] as const;
export type PayItemType = (typeof PAY_ITEM_TYPES)[number];
export const PAY_ITEM_LABELS: Record<PayItemType, string> = {
  earning: "Earning",
  deduction: "Employee deduction",
  contribution: "Employer contribution",
};

export const MAX_PAY_ITEMS = 100;
const date = z.iso.date();
const payLine = z.object({
  itemId: z.string().min(1).max(80),
  assessment: z.enum(["amount", "not_applicable"]).default("amount"),
  amount: z.string().max(30),
  reason: z.string().trim().max(500).default(""),
});
export type PayrollLine = z.output<typeof payLine>;
/** Before migration 0058 the statutory block was stored as `malaysia`.
 *  Approved snapshots keep their `draft` as it was, so read either name. */
function legacyStatutory(value: unknown): unknown {
  if (
    value &&
    typeof value === "object" &&
    "malaysia" in value &&
    !("statutory" in value)
  ) {
    const { malaysia, ...rest } = value as Record<string, unknown>;
    return { ...rest, statutory: malaysia };
  }
  return value;
}
const draftObject = z.object({
  workerId: z.number().int().positive(),
  periodStart: date,
  periodEnd: date,
  accountingDate: date,
  cutoffReviewed: z.boolean().optional(),
  gross: z.string().max(30),
  particulars: z.string().trim().max(2000).default(""),
  items: z.array(payLine).max(MAX_PAY_ITEMS),
  // Automatic statutory rules of the business country's module
  // (`$lib/payroll/statutory.ts`). Opening amounts are keyed by the module's
  // opening fields.
  statutory: z
    .object({
      confirmed: z.boolean(),
      opening: z
        .record(z.string().max(40), z.string().max(30))
        .refine((opening) => Object.keys(opening).length <= 10, {
          message: "Too many opening amounts.",
        })
        .optional(),
    })
    .optional(),
});
export const payrollDraftSchema = z
  .preprocess(legacyStatutory, draftObject)
  .refine((draft) => draft.periodStart <= draft.periodEnd, {
    message: "The period ends before it starts.",
  })
  .refine(
    (draft) =>
      new Set(draft.items.map((line) => line.itemId)).size ===
      draft.items.length,
    {
      message: "Add each pay item only once.",
    },
  );
export type PayrollDraft = z.output<typeof payrollDraftSchema>;
export type PayrollSnapshot = {
  version: 2;
  reference: string;
  draft: PayrollDraft;
  employer: { name: string; address: string; registrationNo: string };
  worker: { name: string; address: string; registrationNo: string };
  grossMinor: number;
  netMinor: number;
  employerCostMinor: number;
  statutory?: {
    rules: string;
    month: string;
    fromMonth: string;
    /** False if year-to-date history was unavailable and withholding was disabled. */
    openingComplete?: boolean;
    /** Keyed by the module's opening fields. */
    yearToDate: Record<string, number>;
  };
  components: {
    itemId: string;
    name: string;
    type: PayItemType;
    amountMinor: number;
    expenseAccountId: number | null;
    remittanceKey: string | null;
  }[];
  mappings: {
    kind: string;
    label: string;
    amountMinor: number;
    expenseAccountId: number | null;
    liabilityAccountId: number;
    payeeContactId: number | null;
    accountName: string;
    payeeName: string | null;
  }[];
};
