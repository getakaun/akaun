export type DepositTerms = {
  kind: "percent" | "fixed";
  /** Hundredths of a percentage point, or whole minor units of the quote currency. */
  value: number;
  /** Null means the balance is due on delivery. */
  balanceDueDate: string | null;
};

export function requiredDepositMinor(
  totalMinor: number,
  terms: DepositTerms,
): number {
  if (terms.kind === "fixed") return terms.value;
  // Split the calculation so a safe whole-minor-unit total stays exact.
  const whole = Math.trunc(totalMinor / 10_000);
  const remainder = totalMinor % 10_000;
  return whole * terms.value + Math.round((remainder * terms.value) / 10_000);
}
