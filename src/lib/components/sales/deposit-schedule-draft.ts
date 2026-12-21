import { parseMinor } from "$lib/money-input.js";
import type { PresetMilestone } from "$lib/sales/deposit-terms.js";

export type MilestoneDraft = {
  id: number;
  label: string;
  kind: PresetMilestone["kind"];
  amount: string;
  due: PresetMilestone["due"]["kind"];
};

export type DepositScheduleDraft = {
  milestones: MilestoneDraft[];
};

export function depositScheduleDraft(
  milestones: PresetMilestone[] = [],
): DepositScheduleDraft {
  return {
    milestones: milestones.map(({ label, kind, value, due }, index) => ({
      id: index + 1,
      label,
      kind,
      amount: (value / 100).toFixed(2),
      due: due.kind,
    })),
  };
}

export function draftPaymentSchedule(
  draft: DepositScheduleDraft,
): { ok: true; milestones: PresetMilestone[] } | { ok: false; reason: string } {
  if (!draft.milestones.length)
    return { ok: false, reason: "Add at least one advance milestone." };

  const milestones: PresetMilestone[] = [];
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
      due: { kind: row.due },
    });
  }
  return {
    ok: true,
    milestones,
  };
}
