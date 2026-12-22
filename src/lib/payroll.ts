import { z } from "zod";

export const PAYROLL_SCHEMES = ["epf", "socso", "eis", "pcb"] as const;
export const PAYROLL_KINDS = ["salary", ...PAYROLL_SCHEMES] as const;
export type PayrollKind = (typeof PAYROLL_KINDS)[number];
export type PayrollScheme = (typeof PAYROLL_SCHEMES)[number];
export const PAYROLL_LABELS: Record<PayrollKind, string> = {
  salary: "Salary",
  epf: "EPF",
  socso: "SOCSO",
  eis: "EIS",
  pcb: "PCB",
};
const date = z.iso.date();
const assessment = z.object({
  applicability: z.enum(["review_required", "not_applicable", "applicable"]),
  employee: z.string().max(30),
  employer: z.string().max(30),
  reason: z.string().trim().max(500).default(""),
});
export const payrollDraftSchema = z
  .object({
    workerId: z.number().int().positive(),
    periodStart: date,
    periodEnd: date,
    accountingDate: date,
    cutoffReviewed: z.boolean().optional(),
    gross: z.string().max(30),
    particulars: z.string().trim().max(2000).default(""),
    schemes: z.object({
      epf: assessment,
      socso: assessment,
      eis: assessment,
      pcb: assessment,
    }),
  })
  .refine((v) => v.periodStart <= v.periodEnd, {
    message: "The period ends before it starts.",
  });
export type PayrollDraft = z.output<typeof payrollDraftSchema>;
export type PayrollSnapshot = {
  version: 1;
  reference: string;
  draft: PayrollDraft;
  employer: { name: string; address: string; registrationNo: string };
  worker: { name: string; address: string; registrationNo: string };
  grossMinor: number;
  netMinor: number;
  employerCostMinor: number;
  components: {
    kind: PayrollScheme;
    employeeMinor: number;
    employerMinor: number;
  }[];
  mappings: {
    kind: PayrollKind;
    expenseAccountId: number | null;
    liabilityAccountId: number;
    payeeContactId: number | null;
    accountName: string;
    payeeName: string | null;
  }[];
};

export function emptyPayrollSchemes(): PayrollDraft["schemes"] {
  return Object.fromEntries(
    PAYROLL_SCHEMES.map((kind) => [
      kind,
      {
        applicability: "review_required",
        employee: "0.00",
        employer: "0.00",
        reason: "",
      },
    ]),
  ) as PayrollDraft["schemes"];
}
