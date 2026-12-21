import { parseMinor } from "$lib/money-input.js";
import {
  paymentSchedule,
  type AdvanceMilestone,
  type DepositTerms,
  type PaymentSchedule,
} from "$lib/sales/deposit-terms.js";

export type MilestoneDraft = {
  id: number;
  label: string;
  kind: AdvanceMilestone["kind"];
  amount: string;
  due: AdvanceMilestone["due"]["kind"];
  date: string;
};

export type DepositScheduleDraft = {
  milestones: MilestoneDraft[];
  balanceDueDate: string;
};

export function depositScheduleDraft(
  terms?: DepositTerms | null,
): DepositScheduleDraft {
  if (!terms) return { milestones: [], balanceDueDate: "" };
  const { milestones, balanceDueDate } = paymentSchedule(terms);
  return {
    milestones: milestones.map(({ label, kind, value, due }, index) => ({
      id: index + 1,
      label,
      kind,
      amount: (value / 100).toFixed(2),
      due: due.kind,
      date: due.kind === "date" ? due.date : "",
    })),
    balanceDueDate: balanceDueDate ?? "",
  };
}

export function draftPaymentSchedule(
  draft: DepositScheduleDraft,
): { ok: true; terms: PaymentSchedule | null } | { ok: false; reason: string } {
  if (!draft.milestones.length) return { ok: true, terms: null };

  const milestones: AdvanceMilestone[] = [];
  for (const [index, row] of draft.milestones.entries()) {
    const label = row.label.trim();
    if (!label)
      return { ok: false, reason: `Name advance milestone ${index + 1}.` };
    const amount = parseMinor(row.amount);
    if (!amount.ok || amount.minor <= 0)
      return { ok: false, reason: `Enter the amount for ${label}.` };
    milestones.push({
      label,
      kind: row.kind,
      value: amount.minor,
      due:
        row.due === "date"
          ? { kind: "date", date: row.date }
          : { kind: row.due },
    });
  }
  return {
    ok: true,
    terms: { milestones, balanceDueDate: draft.balanceDueDate || null },
  };
}
