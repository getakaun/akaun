import type { PayItemType } from "$lib/payroll.js";
import {
  MALAYSIA_PAY_ITEMS,
  MALAYSIA_RULE_VERSION,
  calculateMalaysiaPayroll,
  malaysiaPayrollMonth,
} from "./malaysia.js";

/**
 * The statutory payroll rules a business country brings: its fixed-id pay
 * items, the pay months the rules cover, the year-to-date amounts an approval
 * carries forward, and the calculation. The business country (Settings →
 * General) picks the module; nothing else does. Shared with the client, so it
 * holds no server import and no state.
 *
 * Opening and year-to-date amounts are keyed by `openingFields`: a module's
 * calculation reads them back from the previous approved payslip's snapshot.
 */
export type StatutoryPayrollModule = {
  country: string;
  ruleVersion: string;
  /** What the rules calculate: "EPF, SOCSO, EIS and PCB". */
  label: string;
  /** The rules' name in a sentence: "Malaysia 2026". */
  rulesName: string;
  /** The pay months covered, in a sentence: "2026 pay months". */
  coverage: string;
  /** The employee conditions the preparer confirms before automatic mode. */
  eligibility: string;
  /** When to use manual amounts instead. */
  eligibilityHint: string;
  payItems: readonly { id: string; name: string; type: PayItemType }[];
  coversMonth(month: string): boolean;
  openingFields: readonly { key: string; label: string }[];
  requiresOpening(enabledItems: ReadonlySet<string>): boolean;
  /** Amounts in minor units by pay item id. Throws when the input is outside the rules. */
  calculate(
    month: string,
    grossMinor: number,
    opening: Record<string, number>,
    enabledItems?: ReadonlySet<string>,
  ): Record<string, number>;
  /** The year-to-date totals after this month, keyed like `openingFields`. */
  yearToDate(
    opening: Record<string, number>,
    grossMinor: number,
    amounts: Record<string, number>,
  ): Record<string, number>;
};

const malaysia: StatutoryPayrollModule = {
  country: "MY",
  ruleVersion: MALAYSIA_RULE_VERSION,
  label: "EPF, SOCSO, EIS and PCB",
  rulesName: "Malaysia 2026",
  coverage: "2026 pay months",
  eligibility:
    "Malaysian employee aged 18–59, with EPF Part A, SOCSO first category, EIS, and resident PCB Category 1 (single, no dependants). This month is regular base pay only, paid in the same month.",
  eligibilityHint:
    "Use manual amounts for SKBBK participants, prior-employer income, optional tax claims, zakat, special tax treatment, or additional remuneration.",
  payItems: MALAYSIA_PAY_ITEMS,
  coversMonth: malaysiaPayrollMonth,
  requiresOpening: (enabledItems) => enabledItems.has("my-pcb"),
  openingFields: [
    { key: "gross", label: "Prior gross pay" },
    { key: "epf", label: "Prior employee EPF" },
    { key: "pcb", label: "Prior PCB" },
  ],
  calculate: (month, grossMinor, opening, enabledItems) =>
    calculateMalaysiaPayroll(
      month,
      grossMinor,
      {
        gross: opening.gross ?? 0,
        epf: opening.epf ?? 0,
        pcb: opening.pcb ?? 0,
      },
      enabledItems?.has("my-epf-employee") ?? true,
    ),
  yearToDate: (opening, grossMinor, amounts) => ({
    gross: (opening.gross ?? 0) + grossMinor,
    epf: (opening.epf ?? 0) + (amounts["my-epf-employee"] ?? 0),
    pcb: (opening.pcb ?? 0) + (amounts["my-pcb"] ?? 0),
  }),
};

const MODULES: readonly StatutoryPayrollModule[] = [malaysia];

export function statutoryModuleFor(
  country: string | null | undefined,
): StatutoryPayrollModule | null {
  return MODULES.find((module) => module.country === country) ?? null;
}

/** The module whose fixed-id pay items include `id`, whatever the country. */
export function statutoryModuleOfItem(
  id: string,
): StatutoryPayrollModule | null {
  return (
    MODULES.find((module) => module.payItems.some((item) => item.id === id)) ??
    null
  );
}

export function isStatutoryItemOf(
  module: StatutoryPayrollModule | null | undefined,
  id: string,
): boolean {
  return !!module?.payItems.some((item) => item.id === id);
}

/** The country's enabled items, used by both the editor and approval. */
export function activeStatutoryItems(
  module: StatutoryPayrollModule,
  items: { id: string; active: boolean }[],
): Set<string> {
  return new Set(
    items
      .filter((item) => item.active && isStatutoryItemOf(module, item.id))
      .map((item) => item.id),
  );
}
