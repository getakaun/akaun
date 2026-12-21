import { desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  accounts,
  payrollControls,
  payrollDocuments,
  payrollHistory,
  payrollObligations,
  payrollPaymentRecords,
  ledgerMovements,
  ledgerRecords,
  settlements,
} from "../db/schema.js";
import type { LedgerDb } from "../ledger/types.js";
import { getRecord } from "./ledger.js";
import { getSide } from "./settlements.js";
import { outstandingOf } from "../ledger/settlement-rules.js";

/** Call only after payroll.read has been checked by the application operation. */
export function payrollDocument(db: LedgerDb, id: number) {
  const document = db
    .select()
    .from(payrollDocuments)
    .where(eq(payrollDocuments.id, id))
    .get();
  if (!document) return null;
  const accrual = document.accrualRecordId
    ? getRecord(db, document.accrualRecordId)
    : null;
  const voided = !!accrual?.voidedByRecordId;
  const obligations = db
    .select()
    .from(payrollObligations)
    .where(eq(payrollObligations.documentId, id))
    .all()
    .map((row) => {
      const side = getSide(db, row.movementId)!;
      return {
        ...row,
        amountMinor: Math.abs(side.amountMinor),
        outstandingMinor: voided ? 0 : outstandingOf(side),
      };
    });
  const movementIds = obligations.map((r) => r.movementId);
  const payments = movementIds.length
    ? db
        .select({
          settlementId: settlements.id,
          amountMinor: settlements.amountMinor,
          owedMovementId: settlements.owedMovementId,
          reversedAt: settlements.reversedAt,
          recordId: ledgerRecords.id,
          date: ledgerRecords.date,
          reference: sql<string>`(SELECT reason FROM payroll_history WHERE document_id = ${id} AND record_id = ${ledgerRecords.id} AND action = 'payment' ORDER BY id LIMIT 1)`,
          operationKey: payrollPaymentRecords.operationKey,
        })
        .from(settlements)
        .innerJoin(
          ledgerMovements,
          eq(ledgerMovements.id, settlements.paymentMovementId),
        )
        .innerJoin(
          ledgerRecords,
          eq(ledgerRecords.id, ledgerMovements.recordId),
        )
        .innerJoin(
          payrollPaymentRecords,
          eq(payrollPaymentRecords.recordId, ledgerRecords.id),
        )
        .where(inArray(settlements.owedMovementId, movementIds))
        .all()
    : [];
  const outstandingMinor = obligations.reduce(
    (sum, r) => sum + r.outstandingMinor,
    0,
  );
  return {
    ...document,
    version: String(document.revision),
    voided,
    obligations,
    payments,
    outstandingMinor,
    state: !accrual
      ? "Draft"
      : voided
        ? "Voided"
        : outstandingMinor === 0
          ? "Paid"
          : obligations.some((o) => o.outstandingMinor < o.amountMinor)
            ? "Part paid"
            : "Unpaid",
    history: db
      .select()
      .from(payrollHistory)
      .where(eq(payrollHistory.documentId, id))
      .orderBy(desc(payrollHistory.id))
      .all(),
  };
}

export function listPayrollDocuments(db: LedgerDb, beforeId?: number) {
  return db
    .select({ id: payrollDocuments.id })
    .from(payrollDocuments)
    .where(beforeId ? lt(payrollDocuments.id, beforeId) : undefined)
    .orderBy(desc(payrollDocuments.id))
    .limit(200)
    .all()
    .map((r) => payrollDocument(db, r.id)!);
}

export function payrollActivePaymentAllocations(
  db: LedgerDb,
  recordId: number,
) {
  return db
    .select({ settlement: settlements, movement: ledgerMovements })
    .from(settlements)
    .innerJoin(
      ledgerMovements,
      eq(ledgerMovements.id, settlements.paymentMovementId),
    )
    .where(eq(ledgerMovements.recordId, recordId))
    .all()
    .filter((r) => r.settlement.reversedAt === null);
}

/** Compare the complete subledger, including controls retained after remapping. */
export function payrollReconciliation(db: LedgerDb) {
  return db
    .select({
      accountId: payrollControls.accountId,
      kind: payrollControls.kind,
      name: accounts.name,
      glMinor: sql<number>`coalesce((SELECT -sum(amount_minor) FROM ledger_movements WHERE account_id = ${payrollControls.accountId}), 0)`,
      outstandingMinor: sql<number>`coalesce((SELECT sum(-m.amount_minor - coalesce((SELECT sum(s.amount_minor) FROM settlements s WHERE s.owed_movement_id = m.id AND s.reversed_at IS NULL), 0)) FROM payroll_obligations o JOIN ledger_movements m ON m.id = o.movement_id JOIN ledger_records r ON r.id = m.record_id WHERE o.account_id = ${payrollControls.accountId} AND r.reverses_record_id IS NULL AND NOT EXISTS (SELECT 1 FROM ledger_records v WHERE v.reverses_record_id = r.id)), 0)`,
      unownedMovements: sql<number>`(SELECT count(*) FROM ledger_movements m JOIN ledger_records r ON r.id = m.record_id WHERE m.account_id = ${payrollControls.accountId} AND NOT EXISTS (SELECT 1 FROM payroll_documents d WHERE d.accrual_record_id = r.id OR d.accrual_record_id = r.reverses_record_id) AND NOT EXISTS (SELECT 1 FROM payroll_payment_records p WHERE p.record_id = r.id OR p.record_id = r.reverses_record_id))`,
    })
    .from(payrollControls)
    .innerJoin(accounts, eq(accounts.id, payrollControls.accountId))
    .all()
    .map((row) => ({
      ...row,
      differenceMinor: row.glMinor - row.outstandingMinor,
    }));
}
