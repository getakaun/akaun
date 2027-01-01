import { eq, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import {
  settings,
  ledgerRecords,
  quotations,
  invoices,
  purchaseOrderRevisions,
  contacts,
  payrollDocuments,
  taxWorksheetRevisions,
} from "./db/schema.js";

export const SETTING_KEYS = {
  // The business country (ISO 3166-1 alpha-2), set in Settings → General. Tax
  // worksheets default to it and payroll picks its statutory rules from it.
  // Independent of the book currency. Locked by `isCountryLocked`.
  companyCountry: "company.country",
  // Inclusive book-wide accounting lock; empty or absent means no closed months.
  accountingClosedThrough: "accounting.closedThrough",
  // Which account new records pre-select as the one that paid or received
  // (FR-011). Written by the ledger upgrade's account seeding, changeable in
  // Settings once more than one account exists.
  ledgerDefaultAccountId: "ledger_default_account_id",
  reimbursementDefaultPayeeContactId: "reimbursements.defaultPayeeContactId",
  // The ledger upgrade's phase, before-snapshot, backup path and report (D-15).
  ledgerUpgradeState: "ledger_upgrade_state",
  // Set once `expenses` + `income` have been merged into `records` and
  // `journal` renamed to `adjustments`. The merge is idempotent, but a rerun
  // would re-grant a permission an administrator deliberately removed
  // afterwards, so it runs exactly once (data-model.md §3).
  recordsPermissionMerged: "permissions.recordsMerged",
  currencyCode: "display.currencyCode",
  autoImportApiKey: "autoImport.apiKey",
  autoImportModel: "autoImport.model",
  autoImportEnabled: "autoImport.enabled",
  autoImportParallelTasks: "autoImport.parallelTasks",
  autoImportCategoryHints: "autoImport.categoryHints",
  autoImportRateLimitMs: "autoImport.rateLimitMs",
  autoImportFreeModelsOnly: "autoImport.freeModelsOnly",
  autoImportCustomInstructions: "autoImport.customInstructions",
  autoImportDuplicateThreshold: "autoImport.duplicateThreshold",
  // The OAuth client id Sign in with ChatGPT issued this installation on its
  // first sign-in. Reused for later sign-ins, so each one does not register
  // Akaun with OpenAI again.
  companyName: "company.name",
  companyAddress: "company.address",
  companyRegistrationNo: "company.registrationNo",
  companyLogoPath: "company.logoPath",
  companyLetterheadPath: "company.letterheadPath",
  pdfInvoiceLayoutKey: "pdf.invoiceLayoutKey",
  pdfQuotationLayoutKey: "pdf.quotationLayoutKey",
  pdfThemeColor: "pdf.themeColor",
  // What a PDF prints at the top: the company name as text, or the letterhead
  // image. A choice of content, so it is one setting for every layout.
  pdfHeader: "pdf.header",
  sequenceTemplate: "documentNumbers.template",
  // Days from issue to due (invoices) and to expiry (quotations) that a new
  // document starts with. Read through `documentDefaults` in
  // sales/defaults.ts, which owns the parsing: unset means 30, empty means none.
  invoiceDueDays: "documents.invoiceDueDays",
  quotationValidDays: "documents.quotationValidDays",
  paymentSchedulePresets: "documents.paymentSchedulePresets",
  // Set once the default groups have been written, so a default group an
  // administrator deleted is not written again (admin/seed-groups.ts).
  groupsSeeded: "groups.seeded",
} as const;

export function getSetting(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: BunSQLiteDatabase<any>,
  key: string,
): string | null {
  const row = db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .get();
  return row?.value ?? null;
}

export function setSetting(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: BunSQLiteDatabase<any>,
  key: string,
  value: string,
): void {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value },
    })
    .run();
}

// True once the business has issued any real document — at that point currency
// and sequence-number-format settings must become immutable, since changing
// either after the fact would corrupt historical amounts/numbering.
export function hasAnyDocuments(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: BunSQLiteDatabase<any>,
): boolean {
  return [ledgerRecords, quotations, invoices, purchaseOrderRevisions].some(
    (table) =>
      (db
        .select({ n: sql<number>`count(*)` })
        .from(table)
        .get()?.n ?? 0) > 0,
  );
}

/** The business country, or null while it has not been chosen. */
export function getCompanyCountry(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: BunSQLiteDatabase<any>,
): string | null {
  return getSetting(db, SETTING_KEYS.companyCountry) || null;
}

// The country locks like the currency: once a payslip was approved under a
// country's statutory rules, or a tax worksheet was finalised, changing it would
// leave that history under rules the book no longer claims. A voided payslip
// still counts — its rows exist. While no country is set there is nothing to
// lock, so an existing book can always choose one once.
export function isCountryLocked(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: BunSQLiteDatabase<any>,
): boolean {
  if (!getCompanyCountry(db)) return false;
  const statutoryPayslip = db
    .select({ id: payrollDocuments.id })
    .from(payrollDocuments)
    .where(sql`json_extract(${payrollDocuments.snapshot}, '$.statutory') IS NOT NULL`)
    .limit(1)
    .get();
  if (statutoryPayslip) return true;
  return !!db
    .select({ id: taxWorksheetRevisions.id })
    .from(taxWorksheetRevisions)
    .where(eq(taxWorksheetRevisions.status, "finalised"))
    .limit(1)
    .get();
}

/** A stale or cleared default never silently selects a different recipient. */
export function defaultReimbursementPayeeId(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: BunSQLiteDatabase<any>,
): number | null {
  const id = Number(
    getSetting(db, SETTING_KEYS.reimbursementDefaultPayeeContactId),
  );
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return (
    db
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.id, id))
      .get()?.id ?? null
  );
}
