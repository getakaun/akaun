import { z } from "zod";
import type { MalaysiaYearToDate } from "./payroll/malaysia.js";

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
export const payrollDraftSchema = z
  .object({
    workerId: z.number().int().positive(),
    periodStart: date,
    periodEnd: date,
    accountingDate: date,
    cutoffReviewed: z.boolean().optional(),
    gross: z.string().max(30),
    particulars: z.string().trim().max(2000).default(""),
    items: z.array(payLine).max(MAX_PAY_ITEMS),
    malaysia: z
      .object({
        confirmed: z.boolean(),
        opening: z
          .object({
            gross: z.string().max(30),
            epf: z.string().max(30),
            pcb: z.string().max(30),
          })
          .optional(),
      })
      .optional(),
  })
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
    yearToDate: MalaysiaYearToDate;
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
