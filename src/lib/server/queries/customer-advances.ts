import { and, eq, inArray, sql } from "drizzle-orm";
import {
  customerAdvanceEntries,
  ledgerMovements,
  ledgerRecords,
} from "../db/schema.js";
import type { LedgerDb } from "../ledger/types.js";
import { notVoided } from "./void-state.js";

export function advanceEntry(db: LedgerDb, recordId: number) {
  return db
    .select()
    .from(customerAdvanceEntries)
    .where(eq(customerAdvanceEntries.recordId, recordId))
    .get();
}

export function hasLinkedAdvance(db: LedgerDb, quoteId: number) {
  return (
    db
      .select({ id: customerAdvanceEntries.recordId })
      .from(customerAdvanceEntries)
      .where(eq(customerAdvanceEntries.quoteId, quoteId))
      .get() !== undefined
  );
}

export function isAdvanceMovement(db: LedgerDb, movementIds: number[]) {
  return (
    db
      .select({ id: ledgerMovements.id })
      .from(ledgerMovements)
      .innerJoin(
        customerAdvanceEntries,
        eq(customerAdvanceEntries.recordId, ledgerMovements.recordId),
      )
      .where(inArray(ledgerMovements.id, movementIds))
      .get() !== undefined
  );
}

/** Activity is derived from the live postings and the links to the payment that funded them. */
export function customerAdvances(
  db: LedgerDb,
  filters: {
    recordId?: number;
    contactId?: number;
    quoteId?: number;
  },
) {
  const receipts = db
    .select({
      recordId: ledgerRecords.id,
      number: ledgerRecords.recordNumber,
      date: ledgerRecords.date,
      contactId: ledgerRecords.contactId,
      currency: ledgerRecords.currency,
      quoteId: customerAdvanceEntries.quoteId,
      receivedMinor: sql<number>`abs(${ledgerMovements.amountMinor})`,
    })
    .from(customerAdvanceEntries)
    .innerJoin(
      ledgerRecords,
      eq(ledgerRecords.id, customerAdvanceEntries.recordId),
    )
    .innerJoin(
      ledgerMovements,
      eq(ledgerMovements.id, customerAdvanceEntries.controlMovementId),
    )
    .where(
      and(
        eq(customerAdvanceEntries.kind, "receipt"),
        notVoided(ledgerRecords.id),
        filters.recordId === undefined
          ? undefined
          : eq(ledgerRecords.id, filters.recordId),
        filters.contactId === undefined
          ? undefined
          : eq(ledgerRecords.contactId, filters.contactId),
        filters.quoteId === undefined
          ? undefined
          : eq(customerAdvanceEntries.quoteId, filters.quoteId),
      ),
    )
    .orderBy(ledgerRecords.date, ledgerRecords.id)
    .all();
  if (!receipts.length) return [];
  const activity = db
    .select({
      advanceRecordId: customerAdvanceEntries.advanceRecordId,
      kind: customerAdvanceEntries.kind,
      recordId: ledgerRecords.id,
      date: ledgerRecords.date,
      invoiceId: customerAdvanceEntries.invoiceId,
      amountMinor: ledgerMovements.amountMinor,
    })
    .from(customerAdvanceEntries)
    .innerJoin(
      ledgerRecords,
      eq(ledgerRecords.id, customerAdvanceEntries.recordId),
    )
    .innerJoin(
      ledgerMovements,
      eq(ledgerMovements.id, customerAdvanceEntries.controlMovementId),
    )
    .where(
      and(
        inArray(
          customerAdvanceEntries.advanceRecordId,
          receipts.map((receipt) => receipt.recordId),
        ),
        notVoided(ledgerRecords.id),
      ),
    )
    .orderBy(ledgerRecords.date, ledgerRecords.id)
    .all();
  const byReceipt = Map.groupBy(activity, (item) => item.advanceRecordId);
  return receipts.map((receipt) => {
    const entries = byReceipt.get(receipt.recordId) ?? [];
    const appliedMinor = entries.reduce(
      (total, item) =>
        total + (item.kind === "application" ? item.amountMinor : 0),
      0,
    );
    const refundedMinor = entries.reduce(
      (total, item) => total + (item.kind === "refund" ? item.amountMinor : 0),
      0,
    );
    return {
      ...receipt,
      appliedMinor,
      refundedMinor,
      unappliedMinor: receipt.receivedMinor - appliedMinor - refundedMinor,
      activity: entries,
    };
  });
}

export function customerAdvanceBalance(db: LedgerDb, contactId: number) {
  return customerAdvances(db, { contactId }).reduce(
    (total, item) => total + item.unappliedMinor,
    0,
  );
}
