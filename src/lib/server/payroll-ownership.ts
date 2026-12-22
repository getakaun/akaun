import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  payrollControls,
  payrollDocuments,
  payrollMappings,
  payrollItems,
  payrollObligations,
  payrollPaymentRecords,
  ledgerMovements,
  ledgerRecords,
} from "./db/schema.js";
import type { LedgerDb } from "./ledger/types.js";

// Internal capability, never derived from request fields. All callbacks are synchronous.
const domainWrite = new AsyncLocalStorage<boolean>();
export function withPayrollWrite<T>(fn: () => T): T {
  return domainWrite.run(true, fn);
}
export class PayrollOwnershipError extends Error {}
export const PAYROLL_OWNED_REASON =
  "This entry belongs to Payroll. Use its payroll correction workflow.";
function ready(db: LedgerDb) {
  return !!db.get(
    sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_controls'`,
  );
}
export function payrollControlIds(db: LedgerDb): number[] {
  return ready(db)
    ? db
        .select()
        .from(payrollControls)
        .all()
        .map((r) => r.accountId)
    : [];
}
export function payrollRecordOwned(db: LedgerDb, id: number): boolean {
  if (!ready(db)) return false;
  const record = db
    .select({ reverses: ledgerRecords.reversesRecordId })
    .from(ledgerRecords)
    .where(eq(ledgerRecords.id, id))
    .get();
  const ids = record?.reverses ? [id, record.reverses] : [id];
  return (
    !!db
      .select({ id: payrollDocuments.id })
      .from(payrollDocuments)
      .where(inArray(payrollDocuments.accrualRecordId, ids))
      .get() ||
    !!db
      .select()
      .from(payrollPaymentRecords)
      .where(inArray(payrollPaymentRecords.recordId, ids))
      .get()
  );
}
export function payrollRecordReason(db: LedgerDb, id: number): string | null {
  return !domainWrite.getStore() && payrollRecordOwned(db, id)
    ? PAYROLL_OWNED_REASON
    : null;
}
export function assertPayrollRecordWritable(db: LedgerDb, id: number) {
  const reason = payrollRecordReason(db, id);
  if (reason) throw new PayrollOwnershipError(reason);
}
export function assertPayrollControlsWritable(
  db: LedgerDb,
  accountIds: number[],
) {
  if (domainWrite.getStore() || !ready(db) || !accountIds.length) return;
  if (
    db
      .select()
      .from(payrollControls)
      .where(inArray(payrollControls.accountId, accountIds))
      .get()
  )
    throw new PayrollOwnershipError(
      "This liability account is reserved for Payroll. Record or correct the transaction in Payroll.",
    );
}
export function payrollContactReferenced(db: LedgerDb, ids: number[]): boolean {
  return (
    ready(db) &&
    ids.length > 0 &&
    (!!db
      .select()
      .from(payrollDocuments)
      .where(inArray(payrollDocuments.workerId, ids))
      .get() ||
      !!db
        .select()
        .from(payrollMappings)
        .where(inArray(payrollMappings.payeeContactId, ids))
        .get() ||
      !!db
        .select()
        .from(payrollObligations)
        .where(inArray(payrollObligations.payeeContactId, ids))
        .get() ||
      !!db
        .select()
        .from(payrollPaymentRecords)
        .where(inArray(payrollPaymentRecords.payeeContactId, ids))
        .get())
  );
}
export function payrollAccountReferenced(db: LedgerDb, id: number): boolean {
  return (
    ready(db) &&
    (!!db
      .select()
      .from(payrollControls)
      .where(eq(payrollControls.accountId, id))
      .get() ||
      !!db
        .select()
        .from(payrollMappings)
        .where(
          or(
            eq(payrollMappings.expenseAccountId, id),
            eq(payrollMappings.liabilityAccountId, id),
          ),
        )
        .get() ||
      (!!db.get(
        sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_items'`,
      ) &&
        !!db
          .select({ id: payrollItems.id })
          .from(payrollItems)
          .where(eq(payrollItems.expenseAccountId, id))
          .get()))
  );
}
export function assertPayrollSettlementWritable(
  db: LedgerDb,
  movementIds: number[],
) {
  if (domainWrite.getStore() || !movementIds.length || !ready(db)) return;
  if (
    db
      .select()
      .from(ledgerMovements)
      .where(
        and(
          inArray(ledgerMovements.id, movementIds),
          inArray(ledgerMovements.accountId, payrollControlIds(db)),
        ),
      )
      .get()
  )
    throw new PayrollOwnershipError(PAYROLL_OWNED_REASON);
}

/** Stored provenance for the narrow settlement extension, never caller authority. */
export function payrollSettlementProvenance(
  db: LedgerDb,
  paymentMovementId: number,
  owedMovementIds: number[],
): boolean {
  if (!domainWrite.getStore() || !ready(db)) return false;
  const payment = db
    .select({
      payee: payrollPaymentRecords.payeeContactId,
      accountId: ledgerMovements.accountId,
    })
    .from(ledgerMovements)
    .innerJoin(
      payrollPaymentRecords,
      eq(payrollPaymentRecords.recordId, ledgerMovements.recordId),
    )
    .where(eq(ledgerMovements.id, paymentMovementId))
    .get();
  if (!payment || !owedMovementIds.length) return false;
  return owedMovementIds.every(
    (movementId) =>
      !!db
        .select()
        .from(payrollObligations)
        .where(
          and(
            eq(payrollObligations.movementId, movementId),
            eq(payrollObligations.accountId, payment.accountId),
            eq(payrollObligations.payeeContactId, payment.payee),
          ),
        )
        .get(),
  );
}
