import { isAdvanceMovement } from "../queries/customer-advances.js";
import { and, eq, inArray } from "drizzle-orm";
import { payrollSettlementProvenance } from "../payroll-ownership.js";
import {
  ledgerMovements,
  ledgerRecords,
  reimbursementEntries,
  settlements,
} from "../db/schema.js";
import { recordAudit } from "../audit.js";
import {
  checkAllocations,
  money,
  outstandingOf,
  settlementDirectionForAccount,
} from "../ledger/settlement-rules.js";
import { DefaultAccountPurpose, LedgerRecordKind } from "$lib/enums.js";
import { requireAccountDefault } from "./account-defaults.js";
import type {
  AllocationRequest,
  LedgerDb,
  Refusable,
  SettlementSide,
} from "../ledger/types.js";
import {
  reverseSettlement,
  getSettlement,
  settlementIdsForPayment,
  getSide,
  getSides,
  insertSettlements,
  recordIdsForSettlement,
} from "../queries/settlements.js";
import { emitSettlementChanged, type DeferredEmits } from "./ledger.js";
import { purchasePaymentRefusal } from "../purchasing/queries.js";
import { inVoidPair, VOIDED_RECORD_REASON } from "../queries/void-state.js";

/**
 * Saying that this payment covered those items, and taking it back.
 *
 * A settlement changes no balance — it is a note, and every "paid" figure on
 * every screen is worked out from it (D-09, FR-012). That is why it is audited
 * in its own right (FR-041): settling is the one action that changes what a
 * record reads as without anyone editing the record.
 */

export function createSettlements(
  db: LedgerDb,
  actingUserId: number,
  paymentMovementId: number,
  allocations: AllocationRequest[],
  /** For a caller running this inside its own transaction (see `DeferredEmits`). */
  deferredEmits?: DeferredEmits,
  advanceAccountId?: number,
): Refusable<number[]> {
  if (allocations.length === 0) {
    return {
      ok: false,
      reason: "Tick at least one item for this payment to cover.",
    };
  }

  const total = allocations.reduce((sum, a) => sum + a.amountMinor, 0);
  if (
    !Number.isSafeInteger(paymentMovementId) ||
    !Number.isSafeInteger(total) ||
    allocations.some(
      (a) =>
        !Number.isSafeInteger(a.owedMovementId) ||
        !Number.isSafeInteger(a.amountMinor) ||
        a.amountMinor <= 0,
    )
  )
    return {
      ok: false,
      reason: "Allocation amounts must be positive safe whole minor units.",
    };
  const payment = getSide(db, paymentMovementId);
  if (!payment) {
    return {
      ok: false,
      reason: "That payment no longer exists. Reload and try again.",
    };
  }
  // A voided record and its reversal are frozen and owe nothing: allocating
  // against either would make the pair stop reading as "never happened".
  if (
    db
      .select({ id: ledgerMovements.id })
      .from(ledgerMovements)
      .where(
        and(
          inArray(ledgerMovements.id, [
            paymentMovementId,
            ...allocations.map((a) => a.owedMovementId),
          ]),
          inVoidPair(ledgerMovements.recordId),
        ),
      )
      .get()
  )
    return { ok: false, reason: VOIDED_RECORD_REASON };

  const purchaseRefusal = purchasePaymentRefusal(
    db,
    allocations.map((allocation) => allocation.owedMovementId),
  );
  if (purchaseRefusal) return { ok: false, reason: purchaseRefusal };

  if (
    advanceAccountId === undefined &&
    isAdvanceMovement(db, [
      paymentMovementId,
      ...allocations.map((entry) => entry.owedMovementId),
    ])
  )
    return {
      ok: false,
      reason: "Use the customer advance action to apply or refund these funds.",
    };

  const payroll = payrollSettlementProvenance(
    db,
    paymentMovementId,
    allocations.map((a) => a.owedMovementId),
  );
  const receivable = payroll
    ? { ok: true as const, value: -1 }
    : requireAccountDefault(db, DefaultAccountPurpose.Receivable);
  if (!receivable.ok && advanceAccountId === undefined) return receivable;
  const payable = payroll
    ? { ok: true as const, value: -1 }
    : requireAccountDefault(db, DefaultAccountPurpose.Payable);
  if (!payable.ok && advanceAccountId === undefined) return payable;
  const reimbursementPayable = requireAccountDefault(
    db,
    DefaultAccountPurpose.ReimbursementsPayable,
  );
  if (
    !payroll &&
    (advanceAccountId !== undefined
      ? payment.accountId !== advanceAccountId
      : settlementDirectionForAccount(payment.accountId, {
          receivableAccountId: receivable.ok ? receivable.value : 0,
          payableAccountId: payable.ok ? payable.value : 0,
        }) === null &&
        (!reimbursementPayable.ok ||
          payment.accountId !== reimbursementPayable.value))
  ) {
    return {
      ok: false,
      reason:
        "That movement is not on the saved account for money owed to us or money we owe.",
    };
  }

  const owedSides = getSides(
    db,
    allocations.map((a) => a.owedMovementId),
  );

  // Accounts payable expenses represent purchases paid personally. Their contact
  // stays the supplier; the reimbursement payment names the person receiving cash.
  // Other settlement kinds continue to require matching contacts.
  for (const allocation of allocations) {
    const owed = owedSides.get(allocation.owedMovementId);
    if (!owed) {
      return {
        ok: false,
        reason:
          "One of the items this payment covers cannot be found — it may have been deleted. Reload and try again.",
      };
    }
    if (owed.accountId !== payment.accountId) {
      return {
        ok: false,
        reason:
          "A payment can only cover items of the same kind — money we owe, or money owed to us, not both.",
      };
    }
    // Payable credit can reimburse personally paid expenses across suppliers.
    // Other named payments cover their own contact's items. Contactless batches trust
    // each settlement to carry its own attribution — but every item it covers
    // must still belong to someone; nothing here settles an unowned side.
    if (payroll) {
      // Payee identity comes from private obligation/payment ownership rows.
    } else if (payment.contactId !== null) {
      const owedRecordId = recordIdsForSettlement(
        db,
        allocation.owedMovementId,
        allocation.owedMovementId,
      )[0];
      const owedRecord = db
        .select()
        .from(ledgerRecords)
        .where(eq(ledgerRecords.id, owedRecordId))
        .get();
      const reimbursement =
        advanceAccountId === undefined &&
        payable.ok &&
        payment.accountId === payable.value &&
        payment.amountMinor > 0 &&
        owed.amountMinor < 0 &&
        owedRecord?.kind === LedgerRecordKind.Expense &&
        owed.contactId !== null;
      if (owed.contactId !== payment.contactId && !reimbursement) {
        return {
          ok: false,
          reason:
            "This payment and that item belong to different people. A payment can only cover what the same person is owed.",
        };
      }
    } else if (owed.contactId === null) {
      return {
        ok: false,
        reason:
          "That item belongs to nobody in particular, so this payment cannot say whose debt it clears.",
      };
    }
    // One side has to be the money going out and the other the money coming in;
    // two sides facing the same way would add to the debt rather than clear it.
    if (Math.sign(owed.amountMinor) === Math.sign(payment.amountMinor)) {
      return {
        ok: false,
        reason: "That item is not something this payment can pay off.",
      };
    }
  }

  const sidesForCheck = new Map<number, SettlementSide>(
    [...owedSides].map(([id, side]) => [id, side]),
  );
  const check = checkAllocations(
    allocations,
    sidesForCheck,
    payment.amountMinor,
  );
  if (!check.ok) return check;

  const allocatedMinor = allocations.reduce((sum, a) => sum + a.amountMinor, 0);
  // `checkAllocations` weighs these against the payment's whole amount; what
  // earlier settlements already put against it is spoken for. Without this a
  // payment could be spread over more than it is, one call at a time.
  if (allocatedMinor > outstandingOf(payment)) {
    const left = outstandingOf(payment);
    return {
      ok: false,
      reason:
        left === 0
          ? "This payment is already fully put against other items."
          : `Only ${money(left)} of this payment is left to put against anything — the rest already covers other items.`,
    };
  }

  // A payment naming one contact may leave part of itself unallocated — the
  // rest just sits as a payment to that person with nothing (yet) put against
  // it. A payment naming none has nobody left to put a remainder on, so it
  // has to be spent in full.
  if (payment.contactId === null) {
    if (
      allocatedMinor + payment.settledMinor !==
      Math.abs(payment.amountMinor)
    ) {
      return {
        ok: false,
        reason:
          "A payment covering no single contact has to be fully allocated — there is nobody left to put the remainder on.",
      };
    }
  }

  const ids = insertSettlements(
    db,
    actingUserId,
    paymentMovementId,
    allocations,
  );

  const touched = new Set<number>();
  for (const [index, allocation] of allocations.entries()) {
    recordAudit(db, {
      recordType: "settlement",
      recordId: ids[index],
      userId: actingUserId,
      action: "create",
    });
    for (const recordId of recordIdsForSettlement(
      db,
      paymentMovementId,
      allocation.owedMovementId,
    )) {
      touched.add(recordId);
    }
  }

  if (deferredEmits)
    deferredEmits.push(() => emitSettlementChanged(db, [...touched]));
  else emitSettlementChanged(db, [...touched]);
  return { ok: true, value: ids };
}

/**
 * Undoes one allocation. Both sides return to outstanding, and any field the
 * settlement was locking becomes editable again (FR-017).
 *
 * A payment naming no contact (a batch across several) must stay fully
 * allocated — there is nobody to leave a remainder on — so taking back one of
 * its allocations takes back all of them, in one transaction. Returns the ids
 * undone.
 */
export function undoSettlement(
  db: LedgerDb,
  id: number,
  actingUserId: number,
  deferredEmits?: DeferredEmits,
  reason?: string,
  reimbursementReversal = false,
  advanceReversal = false,
): Refusable<number[]> {
  const trimmedReason = reason?.trim() ?? "";
  if (trimmedReason.length < 10 || trimmedReason.length > 2000)
    return {
      ok: false,
      reason: "Explain the correction in 10 to 2000 characters.",
    };
  const existing = getSettlement(db, id);
  if (!existing) {
    return { ok: false, reason: "That settlement has already been undone." };
  }

  if (
    !advanceReversal &&
    isAdvanceMovement(db, [existing.paymentMovementId, existing.owedMovementId])
  )
    return {
      ok: false,
      reason: "Reverse the customer advance application or refund as a whole.",
    };

  const sourceId = recordIdsForSettlement(
    db,
    existing.paymentMovementId,
    existing.paymentMovementId,
  )[0];
  if (
    !reimbursementReversal &&
    db
      .select()
      .from(reimbursementEntries)
      .where(eq(reimbursementEntries.recordId, sourceId))
      .get()
  )
    return {
      ok: false,
      reason:
        "This allocation is part of a reimbursement transfer and cannot be reversed separately.",
    };
  const touched = new Set<number>();
  const undone = db.transaction(() => {
    // Recheck under the same transaction as the writes. A legacy batch must
    // include every currently active allocation, even if its preview changed.
    if (!getSettlement(db, id)) return [];
    const payment = getSide(db, existing.paymentMovementId);
    const ids =
      payment && payment.contactId === null
        ? settlementIdsForPayment(db, existing.paymentMovementId)
        : [id];
    const done: number[] = [];
    for (const settlementId of ids) {
      const row = getSettlement(db, settlementId);
      if (!row) continue;
      for (const recordId of recordIdsForSettlement(
        db,
        row.paymentMovementId,
        row.owedMovementId,
      ))
        touched.add(recordId);
      if (!reverseSettlement(db, settlementId, actingUserId, trimmedReason))
        continue;
      recordAudit(db, {
        recordType: "settlement",
        recordId: settlementId,
        userId: actingUserId,
        action: "update",
        changes: [
          {
            field: "allocation",
            before: row,
            after: db
              .select()
              .from(settlements)
              .where(eq(settlements.id, settlementId))
              .get(),
          },
          { field: "reason", before: null, after: trimmedReason },
        ],
      });
      done.push(settlementId);
    }
    return done;
  });

  if (!undone.includes(id)) {
    return { ok: false, reason: "That settlement has already been undone." };
  }

  if (deferredEmits)
    deferredEmits.push(() => emitSettlementChanged(db, [...touched]));
  else emitSettlementChanged(db, [...touched]);
  return { ok: true, value: undone };
}
