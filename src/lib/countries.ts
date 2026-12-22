import { z } from "zod";

// The business country: one setting (`company.country`, Settings → General) that
// tax and payroll both follow. A worksheet and an asset tax scheme still keep
// their own copy, so changing it never rewrites what was already prepared.
// Shared with the client, so it holds no server import.

// ISO 3166-1 alpha-2. Labels come from Intl, so the list is codes only.
const CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL " +
  "BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV " +
  "CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD " +
  "GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM " +
  "IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK " +
  "LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW " +
  "MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR " +
  "PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS " +
  "ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY " +
  "UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

const names = new Intl.DisplayNames(["en"], { type: "region" });

export type Country = { code: string; label: string };
export const COUNTRIES: readonly Country[] = CODES.map((code) => ({
  code,
  label: names.of(code) ?? code,
})).sort((a, b) => a.label.localeCompare(b.label));

const known = new Set(CODES);

export const countrySchema = z
  .string()
  .trim()
  .regex(/^[A-Z]{2}$/, "Use a two-letter country code.");

export function isKnownCountry(code: string): boolean {
  return known.has(code);
}

export function countryLabel(code: string | null | undefined): string {
  if (!code) return "Not selected";
  return COUNTRIES.find((c) => c.code === code)?.label ?? code;
}
