import rules from "./malaysia-2026.json";
import pcb2027 from "./malaysia-2027.json";

const pcbSchedules = new Map([
  ["2026", { individualReliefMinor: 900_000, pcb: rules.pcb }],
  ["2027", pcb2027],
]);
export const MALAYSIA_PAYROLL_COVERAGE = `${[...pcbSchedules.keys()].join(" and ")} pay months`;

export const MALAYSIA_PAY_ITEMS = [
  { id: "my-epf-employee", name: "EPF", type: "deduction" },
  { id: "my-epf-employer", name: "EPF", type: "contribution" },
  { id: "my-socso-employee", name: "SOCSO", type: "deduction" },
  { id: "my-socso-employer", name: "SOCSO", type: "contribution" },
  { id: "my-eis-employee", name: "EIS", type: "deduction" },
  { id: "my-eis-employer", name: "EIS", type: "contribution" },
  { id: "my-pcb", name: "PCB", type: "deduction" },
] as const;
type StatutoryItemId = (typeof MALAYSIA_PAY_ITEMS)[number]["id"];
// Reached through the registry in `./statutory.ts`, which the business
// country selects; nothing else imports this file.

export type MalaysiaYearToDate = { gross: number; epf: number; pcb: number };
type ContributionBand = readonly [
  upTo: number | null,
  employee: number,
  employer: number,
];

function band(
  table: number[][] | (number | null)[][],
  wages: number,
): ContributionBand {
  const row = table.find(([upTo]) => upTo === null || wages <= upTo);
  if (!row || row[1] === null || row[2] === null)
    throw new Error("Missing Malaysian contribution band.");
  return [row[0], row[1], row[2]];
}

function pcbScheduleForMonth(month: string) {
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    return pcbSchedules.get(month.slice(0, 4));
}

export function malaysiaRulesForMonth(month: string) {
  if (!pcbScheduleForMonth(month)) return null;
  const year = month.slice(0, 4);
  return { version: `MY-${year}-standard-monthly`, name: `Malaysia ${year}` };
}

/**
 * Regular remuneration only. Amounts and table cutoffs are integer sen.
 * EPF Part A, SOCSO first category without SKBBK, EIS eligible, resident PCB
 * category 1 with no additional remuneration, rebates or optional reliefs.
 */
export function calculateMalaysiaPayroll(
  month: string,
  gross: number,
  opening: MalaysiaYearToDate,
  includeEmployeeEpf = true,
): Record<StatutoryItemId, number> {
  const pcbSchedule = pcbScheduleForMonth(month);
  if (!pcbSchedule)
    throw new Error(
      `The Malaysia automatic rules cover ${MALAYSIA_PAYROLL_COVERAGE}.`,
    );
  if (
    !Number.isSafeInteger(gross) ||
    gross <= 0 ||
    Object.values(opening).some(
      (value) => !Number.isSafeInteger(value) || value < 0,
    )
  )
    throw new Error(
      "Enter positive base wages and valid year-to-date amounts.",
    );
  if (opening.epf > opening.gross || opening.pcb > opening.gross - opening.epf)
    throw new Error("Year-to-date EPF and PCB cannot exceed prior gross pay.");

  // The Third Schedule supplies fixed contributions up to RM20,000.
  // Above that cutoff each Part A percentage is rounded up to a whole ringgit.
  const [, epfEmployee, epfEmployer] =
    gross <= 2_000_000
      ? band(rules.epf, gross)
      : [
          null,
          Number((BigInt(gross) * 11n + 9_999n) / 10_000n) * 100,
          Number((BigInt(gross) * 12n + 9_999n) / 10_000n) * 100,
        ];
  const [, socsoEmployee, socsoEmployer] = band(
    month < "2026-06" ? rules.socsoBeforeJune : rules.socsoFromJune,
    gross,
  );
  const [, eisEmployee, eisEmployer] = band(rules.eis, gross);

  const monthsRemaining = 12 - Number(month.slice(5));
  const annualEpfLimit = 400_000;
  const priorEpf = Math.min(opening.epf, annualEpfLimit);
  const currentEpf = Math.min(
    includeEmployeeEpf ? epfEmployee : 0,
    annualEpfLimit - priorEpf,
  );
  const futureEpf =
    monthsRemaining === 0
      ? 0
      : Math.min(
          currentEpf,
          Math.floor(
            (annualEpfLimit - priorEpf - currentEpf) / monthsRemaining,
          ),
        );
  const annualChargeable =
    BigInt(opening.gross - priorEpf) +
    BigInt(gross - currentEpf) +
    BigInt(gross - futureEpf) * BigInt(monthsRemaining) -
    BigInt(pcbSchedule.individualReliefMinor);
  const pcbBand =
    annualChargeable > 500_000n
      ? pcbSchedule.pcb.find(
          ([upper]) => upper === null || annualChargeable <= BigInt(upper),
        )
      : undefined;
  let pcb = 0;
  if (pcbBand) {
    const [, lower, percent, baseTax] = pcbBand as [
      number | null,
      number,
      number,
      number,
    ];
    const taxInHundredthsOfSen =
      (annualChargeable - BigInt(lower)) * BigInt(percent) +
      BigInt(baseTax) * 100n;
    const monthlyInSen =
      (taxInHundredthsOfSen - BigInt(opening.pcb) * 100n) /
      (100n * BigInt(monthsRemaining + 1));
    if (monthlyInSen >= 1000n) pcb = Number(((monthlyInSen + 4n) / 5n) * 5n);
  }
  return {
    "my-epf-employee": epfEmployee,
    "my-epf-employer": epfEmployer,
    "my-socso-employee": socsoEmployee,
    "my-socso-employer": socsoEmployer,
    "my-eis-employee": eisEmployee,
    "my-eis-employer": eisEmployer,
    "my-pcb": pcb,
  };
}
