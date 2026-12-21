export type QuotationAdvanceTotals = {
  currency: string;
  receivedMinor: number;
  scheduledMinor: number | null;
  totalMinor: number;
};

export const advanceScheduleWarning =
  "Total advances exceed the scheduled advance amount.";

export const advanceQuotationConfirmation =
  "Confirm this change will take total advances above the quotation total.";

export function projectQuotationAdvance(
  totals: QuotationAdvanceTotals,
  amountMinor: number,
) {
  const projectedMinor = totals.receivedMinor + amountMinor;
  return {
    projectedMinor,
    overSchedule:
      totals.scheduledMinor !== null && projectedMinor > totals.scheduledMinor,
    overQuotation: projectedMinor > totals.totalMinor,
  };
}
