type AdvanceAmount = {
  kind: "percent" | "fixed";
  /** Hundredths of a percentage point, or whole minor units of the quote currency. */
  value: number;
};

export type MilestoneDue =
  | { kind: "acceptance" }
  | { kind: "date"; date: string }
  | { kind: "event" };

export type AdvanceMilestone = AdvanceAmount & {
  label: string;
  due: MilestoneDue;
};

export type PaymentSchedule = {
  milestones: AdvanceMilestone[];
  /** Null means the final balance is due on delivery. */
  balanceDueDate: string | null;
  /** The name as it appeared when the preset was copied onto the quotation. */
  presetName?: string;
};

export type PaymentSchedulePreset = {
  id: string;
  name: string;
  revision: number;
  milestones: PresetMilestone[];
  /** The currency of fixed amounts. A percentage-only preset has no currency. */
  currency: string | null;
};

export type PresetMilestone = Omit<AdvanceMilestone, "due"> & {
  due: { kind: "acceptance" | "event" };
};

export function scheduleFromPreset(
  preset: PaymentSchedulePreset,
): PaymentSchedule {
  return {
    milestones: preset.milestones,
    balanceDueDate: null,
    presetName: preset.name,
  };
}

/** Keep reading the single-deposit shape written by earlier versions. */
export type DepositTerms =
  | PaymentSchedule
  | (AdvanceAmount & Pick<PaymentSchedule, "balanceDueDate">);

export function paymentSchedule(terms: DepositTerms): PaymentSchedule {
  if ("milestones" in terms) return terms;
  return {
    milestones: [
      {
        label: "Refundable deposit",
        kind: terms.kind,
        value: terms.value,
        due: { kind: "acceptance" },
      },
    ],
    balanceDueDate: terms.balanceDueDate,
  };
}

type ScheduleAmounts =
  | {
      ok: true;
      milestones: (AdvanceMilestone & { amountMinor: number })[];
      advanceMinor: number;
      balanceMinor: number;
      balanceDueDate: string | null;
    }
  | { ok: false; reason: string };

export function scheduleAmounts(
  totalMinor: number,
  terms: DepositTerms,
  issueDate?: string,
): ScheduleAmounts {
  const { milestones, balanceDueDate } = paymentSchedule(terms);
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0)
    return {
      ok: false,
      reason: "Enter a positive quotation total for the payment schedule.",
    };
  if (milestones.length === 0)
    return { ok: false, reason: "Add at least one advance milestone." };
  if (issueDate && balanceDueDate && balanceDueDate < issueDate)
    return {
      ok: false,
      reason: "The balance date cannot be before the quotation date.",
    };

  const scale = 10_000n;
  const gross = BigInt(totalMinor);
  let percentSoFar = 0n;
  let advances = 0n;
  const computed = [];
  for (const [index, milestone] of milestones.entries()) {
    const { value, kind, due } = milestone;
    const title = milestone.label || `Milestone ${index + 1}`;
    if (
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      (kind === "percent" && value > 10_000)
    )
      return {
        ok: false,
        reason: `Enter a valid amount or percentage for ${title}.`,
      };
    if (
      due.kind === "date" &&
      (!due.date || (issueDate && due.date < issueDate))
    )
      return {
        ok: false,
        reason: `Choose a date on or after the quotation date for ${title}.`,
      };
    if (due.kind === "date" && balanceDueDate && due.date > balanceDueDate)
      return {
        ok: false,
        reason: `The due date for ${title} cannot be after the final balance date.`,
      };

    const valueInteger = BigInt(value);
    let amountMinor = valueInteger;
    if (kind === "percent") {
      // Round the running percentage so a split of 100% always adds up to the
      // exact total, including when several rows land on half a cent.
      const roundedBefore = (gross * percentSoFar + scale / 2n) / scale;
      percentSoFar += valueInteger;
      amountMinor = (gross * percentSoFar + scale / 2n) / scale - roundedBefore;
    }
    if (amountMinor <= 0n)
      return {
        ok: false,
        reason: `${title} rounds to zero. Increase its amount.`,
      };
    advances += amountMinor;
    computed.push({ ...milestone, amountMinor: Number(amountMinor) });
  }

  const fixed = milestones.reduce(
    (sum, milestone) =>
      sum + (milestone.kind === "fixed" ? BigInt(milestone.value) : 0n),
    0n,
  );
  if (gross * percentSoFar + fixed * scale > gross * scale)
    return {
      ok: false,
      reason:
        "The advance milestones cannot add up to more than the quotation total.",
    };

  return {
    ok: true,
    milestones: computed,
    advanceMinor: Number(advances),
    balanceMinor: Number(gross - advances),
    balanceDueDate,
  };
}

export function milestoneDueLabel(
  due: MilestoneDue,
  formatDate: (date: string) => string,
): string {
  if (due.kind === "date") return formatDate(due.date);
  return due.kind === "acceptance" ? "On acceptance" : "At milestone";
}
