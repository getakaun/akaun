import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { currencyDecimals } from "$lib/currency.js";
import { DefaultAccountPurpose, LedgerRecordKind } from "$lib/enums.js";
import {
  quantityScale,
  type PurchaseDocument,
  type PurchaseDraft,
} from "$lib/purchase-orders.js";
import {
  accountDefaults,
  contacts,
  ledgerMovements,
  ledgerRecords,
  purchaseBillLinks,
  purchaseEvidence,
  purchaseOrderRevisions,
  purchaseOrders,
  purchaseReceipts,
  purchaseShipmentCharges,
} from "../db/schema.js";
import type { LedgerDb } from "../ledger/types.js";
import { getRecord } from "../queries/ledger.js";
import { settlementsForRecord } from "../queries/settlements.js";
import { toMinor } from "../ledger/money.js";
import { inVoidPair, notVoided } from "../queries/void-state.js";
import { lineTotal, units } from "./schema.js";

export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
type Receipt = typeof purchaseReceipts.$inferSelect;

export function findOrder(db: LedgerDb, id: number) {
  return db
    .select()
    .from(purchaseOrders)
    .where(eq(purchaseOrders.id, id))
    .get();
}

export function revisionsFor(db: LedgerDb, orderId: number) {
  return db
    .select({
      revision: purchaseOrderRevisions.revision,
      number: purchaseOrderRevisions.number,
      document: purchaseOrderRevisions.document,
      issuedAt: purchaseOrderRevisions.issuedAt,
      sentAt: purchaseOrderRevisions.sentAt,
      reason: purchaseOrderRevisions.reason,
    })
    .from(purchaseOrderRevisions)
    .where(eq(purchaseOrderRevisions.orderId, orderId))
    .orderBy(desc(purchaseOrderRevisions.revision))
    .all();
}

export function receiptsFor(db: LedgerDb, orderId: number) {
  return db
    .select()
    .from(purchaseReceipts)
    .where(eq(purchaseReceipts.orderId, orderId))
    .orderBy(asc(purchaseReceipts.id))
    .all();
}

// Legacy bills and Auto Import may omit expensePaymentSource. The posting
// on the saved payable account is the source of truth for both paths.
export function isSupplierPayable() {
  return and(
    eq(ledgerRecords.kind, LedgerRecordKind.Expense),
    sql<boolean>`EXISTS (
    SELECT 1 FROM ${ledgerMovements}
    JOIN ${accountDefaults} ON ${ledgerMovements.accountId} = ${accountDefaults.accountId}
    WHERE ${accountDefaults.purpose} = ${DefaultAccountPurpose.Payable}
      AND ${ledgerMovements.recordId} = ${ledgerRecords.id}
      AND ${ledgerMovements.amountMinor} < 0
  )`,
  )!;
}

export function billsFor(db: LedgerDb, orderId: number) {
  return db
    .select({
      link: purchaseBillLinks,
      record: ledgerRecords,
      payable:
        sql<boolean>`case when ${isSupplierPayable()} then 1 else 0 end`.mapWith(
          Boolean,
        ),
      voided:
        sql<boolean>`case when ${inVoidPair(ledgerRecords.id)} then 1 else 0 end`.mapWith(
          Boolean,
        ),
    })
    .from(purchaseBillLinks)
    .leftJoin(ledgerRecords, eq(ledgerRecords.id, purchaseBillLinks.recordId))
    .where(eq(purchaseBillLinks.orderId, orderId))
    .orderBy(asc(purchaseBillLinks.id))
    .all();
}

export function attachmentFor(
  db: LedgerDb,
  orderId: number,
  attachmentId: number,
) {
  return db
    .select()
    .from(purchaseEvidence)
    .where(
      and(
        eq(purchaseEvidence.orderId, orderId),
        eq(purchaseEvidence.id, attachmentId),
      ),
    )
    .get();
}

export function purchaseTotal(draft: PurchaseDraft) {
  const scale = currencyDecimals(draft.currency);
  return draft.lines.reduce(
    (total, line) =>
      total +
      lineTotal(units(line.quantity, quantityScale), line.unitPrice, scale),
    0,
  );
}

export function receivingProgress(
  doc: PurchaseDocument,
  receipts: Receipt[],
  bills: ReturnType<typeof billsFor>,
) {
  return doc.lines.map((line) => {
    const ordered = units(line.quantity, quantityScale);
    let accepted = 0;
    let rejected = 0;
    let billed = 0;
    for (const receipt of receipts) {
      if (receipt.reversedAt) continue;
      const received = receipt.lines.find((part) => part.key === line.key);
      accepted += received?.accepted ?? 0;
      rejected += received?.rejected ?? 0;
    }
    for (const { link, record, voided } of bills) {
      if (!record || voided) continue;
      billed += link.lines.find((part) => part.key === line.key)?.quantity ?? 0;
    }
    return {
      ...line,
      ordered,
      accepted,
      rejected,
      billed,
      remaining: Math.max(0, ordered - accepted),
    };
  });
}

export function evaluateMatches(
  order: PurchaseOrder,
  doc: PurchaseDocument,
  receipts: Receipt[],
  bills: ReturnType<typeof billsFor>,
) {
  const scale = currencyDecimals(doc.currency);
  const progress = receivingProgress(doc, receipts, bills);
  const remaining = new Map(progress.map((line) => [line.key, line.accepted]));
  return bills.map(({ link, record, voided, payable }) => {
    const issues: string[] = [];
    let allocated = 0;
    if (!record || voided) {
      issues.push("The linked bill was voided or removed.");
    } else {
      if (
        (record.supplierContactId ?? record.contactId) !== order.supplierId ||
        record.contactId !== order.supplierId ||
        !payable
      ) {
        issues.push("The record no longer matches this supplier payable.");
      }
      if (record.currency !== doc.currency)
        issues.push("The invoice and order currencies differ.");
      for (const part of link.lines) {
        const line = progress.find((item) => item.key === part.key);
        if (!line) {
          issues.push("A billed line is missing from the order.");
          continue;
        }
        const available = remaining.get(part.key) ?? 0;
        if (part.quantity > available) {
          issues.push(
            `${line.description} has ${(part.quantity - available) / 10 ** quantityScale} billed before receipt.`,
          );
        }
        remaining.set(part.key, Math.max(0, available - part.quantity));
        if (units(part.unitPrice, 4) !== units(part.expectedPrice, 4))
          issues.push(`${line.description} has a different unit price.`);
        allocated += lineTotal(part.quantity, part.unitPrice, scale);
      }
      if (allocated !== toMinor(record.amount, 10 ** (scale - 2)))
        issues.push("The allocated lines differ from the invoice total.");
    }

    // A decision covers these quantities and invoice facts. Changes to the bill
    // or the available receipt quantities send it back to finance for review.
    const key = JSON.stringify([
      issues,
      record?.id,
      record?.date,
      record?.currency,
      record?.amount,
      record?.exchangeRate,
      record?.contactId,
      record?.supplierContactId,
      record?.reference,
      link.lines,
    ]);
    return {
      id: link.id,
      issues,
      key,
      cleared: issues.length > 0 && link.clearance?.key === key,
    };
  });
}

export function purchasePaymentRefusal(
  db: LedgerDb,
  owedMovementIds: number[],
) {
  const ids = db
    .selectDistinct({
      orderId: purchaseBillLinks.orderId,
      linkId: purchaseBillLinks.id,
    })
    .from(purchaseBillLinks)
    .innerJoin(
      ledgerMovements,
      eq(purchaseBillLinks.recordId, ledgerMovements.recordId),
    )
    .where(inArray(ledgerMovements.id, owedMovementIds))
    .all();
  for (const { orderId, linkId } of ids) {
    const order = findOrder(db, orderId);
    const doc = revisionsFor(db, orderId)[0]?.document;
    if (!order || !doc) continue;
    const match = evaluateMatches(
      order,
      doc,
      receiptsFor(db, orderId),
      billsFor(db, orderId),
    ).find((candidate) => candidate.id === linkId);
    if (match?.issues.length && !match.cleared)
      return "A linked supplier bill has a purchase order exception. Ask finance to review it before allocating payment.";
  }
}

export function billCandidates(
  db: LedgerDb,
  order: PurchaseOrder,
  { search, preferredId }: { search?: string; preferredId?: number } = {},
) {
  return db
    .select({
      id: ledgerRecords.id,
      number: ledgerRecords.recordNumber,
      date: ledgerRecords.date,
      description: ledgerRecords.description,
      currency: ledgerRecords.currency,
      amount: ledgerRecords.amount,
      reference: ledgerRecords.reference,
    })
    .from(ledgerRecords)
    .leftJoin(
      purchaseBillLinks,
      eq(purchaseBillLinks.recordId, ledgerRecords.id),
    )
    .leftJoin(
      purchaseShipmentCharges,
      eq(purchaseShipmentCharges.recordId, ledgerRecords.id),
    )
    .where(
      and(
        isSupplierPayable(),
        eq(ledgerRecords.contactId, order.supplierId),
        notVoided(ledgerRecords.id),
        search
          ? sql`instr(lower(coalesce(${ledgerRecords.recordNumber}, '') || ' ' || ${ledgerRecords.description} || ' ' || ${ledgerRecords.reference}), ${search.toLowerCase()}) > 0`
          : undefined,
        sql`${purchaseBillLinks.id} IS NULL`,
        sql`${purchaseShipmentCharges.id} IS NULL`,
      ),
    )
    .orderBy(
      sql`case when ${ledgerRecords.id} = ${preferredId ?? 0} then 0 else 1 end`,
      desc(ledgerRecords.date),
      desc(ledgerRecords.id),
    )
    .limit(100)
    .all();
}

export function purchaseOrderDetail(
  db: LedgerDb,
  order: PurchaseOrder,
  recordsRead: boolean,
) {
  const revisions = revisionsFor(db, order.id);
  const current = revisions[0];
  const receipts = receiptsFor(db, order.id);
  const bills = billsFor(db, order.id);
  const supplier = db
    .select({ name: contacts.legalName })
    .from(contacts)
    .where(eq(contacts.id, order.supplierId))
    .get();
  const matches = current
    ? evaluateMatches(order, current.document, receipts, bills)
    : [];
  return {
    ...order,
    draft: order.draft && { ...order.draft, supplierId: order.supplierId },
    supplierName: current?.document.supplierName ?? supplier?.name ?? "",
    revisions: revisions.map(({ document, ...revision }) => ({
      ...revision,
      issueDate: document.issueDate,
    })),
    document: current?.document ?? null,
    progress: current
      ? receivingProgress(current.document, receipts, bills)
      : [],
    receipts,
    billing: bills
      .map(({ link, record }, index) => ({
        id: link.id,
        invoiceNumber: recordsRead ? link.invoiceNumber : null,
        recordId: recordsRead ? (record?.id ?? null) : null,
        recordNumber: recordsRead ? (record?.recordNumber ?? null) : null,
        clearance:
          recordsRead && matches[index]?.cleared
            ? (link.clearance?.reason ?? null)
            : null,
        issues: recordsRead ? (matches[index]?.issues ?? []) : [],
        flagged: !!matches[index]?.issues.length && !matches[index]?.cleared,
        payment: recordsRead && record ? getRecord(db, record.id) : null,
        settlements:
          recordsRead && record
            ? settlementsForRecord(db, record.id).map((settlement) => ({
                id: settlement.settlementId,
                recordId: settlement.otherRecordId,
                recordNumber: settlement.otherRecordNumber,
                date: settlement.otherDate,
              }))
            : [],
      }))
      .map(({ payment, ...row }) => ({
        ...row,
        paid: payment?.paid ?? false,
        outstandingMinor: payment?.outstandingMinor ?? null,
        voided: payment?.voidedByRecordId != null,
      })),
    costs: recordsRead ? shipmentCosts(db, order.id, bills) : null,
    attachments: db
      .select({
        id: purchaseEvidence.id,
        filename: purchaseEvidence.filename,
        kind: purchaseEvidence.kind,
        shipment: purchaseEvidence.shipment,
      })
      .from(purchaseEvidence)
      .where(eq(purchaseEvidence.orderId, order.id))
      .all(),
  };
}

export type PurchaseDetail = ReturnType<typeof purchaseOrderDetail>;

export function listPurchaseOrders(db: LedgerDb, today: string) {
  const orders = db
    .select()
    .from(purchaseOrders)
    .orderBy(desc(purchaseOrders.id))
    .all();
  return orders.map((order) => {
    const current = revisionsFor(db, order.id)[0];
    const document = current?.document ?? order.draft;
    const receipts = current ? receiptsFor(db, order.id) : [];
    const bills = current ? billsFor(db, order.id) : [];
    const progress = current
      ? receivingProgress(current.document, receipts, bills)
      : [];
    const deliveryDue = document?.deliveryDate ?? "";
    const receiving = progress.some((line) => line.remaining > 0);
    const issues = current
      ? evaluateMatches(order, current.document, receipts, bills)
      : [];
    const committedMinor =
      order.status === "issued" && document
        ? progress.reduce(
            (sum, line) =>
              sum +
              lineTotal(
                line.remaining,
                line.unitPrice,
                currencyDecimals(document.currency),
              ),
            0,
          )
        : 0;
    return {
      id: order.id,
      number: current?.number ?? null,
      status: order.status,
      sent: !!current?.sentAt,
      supplier:
        current?.document.supplierName ??
        db
          .select({ name: contacts.legalName })
          .from(contacts)
          .where(eq(contacts.id, order.supplierId))
          .get()?.name ??
        "",
      date: document?.issueDate ?? "",
      deliveryDue,
      reference: document?.reference ?? "",
      searchLines:
        document?.lines
          .map((line) => `${line.sku} ${line.description}`)
          .join(" ") ?? "",
      currency: document?.currency ?? "",
      totalMinor: document ? purchaseTotal(document) : 0,
      committedMinor,
      overdue:
        order.status === "issued" &&
        !!deliveryDue &&
        deliveryDue < today &&
        receiving,
      awaitingBill: progress.some((line) => line.accepted > line.billed),
      needsReview: issues.some((bill) => bill.issues.length && !bill.cleared),
    };
  });
}

export function purchaseOrderForRecord(db: LedgerDb, recordId: number) {
  const bill = db
    .select({ orderId: purchaseBillLinks.orderId, id: purchaseBillLinks.id })
    .from(purchaseBillLinks)
    .where(eq(purchaseBillLinks.recordId, recordId))
    .get();
  const link =
    bill ??
    db
      .select({ orderId: purchaseShipmentCharges.orderId })
      .from(purchaseShipmentCharges)
      .where(eq(purchaseShipmentCharges.recordId, recordId))
      .get();
  if (!link) return null;
  const order = findOrder(db, link.orderId);
  const revision = order && revisionsFor(db, order.id)[0];
  if (!order || !revision) return null;
  const receipts = bill ? receiptsFor(db, order.id) : [];
  const match = bill
    ? evaluateMatches(
        order,
        revision.document,
        receipts,
        billsFor(db, order.id),
      ).find((item) => item.id === bill.id)
    : null;
  return {
    id: order.id,
    number: revision.number,
    charge: !bill,
    flagged: !!match?.issues.length && !match.cleared,
  };
}

export function chargeCandidates(db: LedgerDb, search: string) {
  return db
    .select({
      id: ledgerRecords.id,
      number: ledgerRecords.recordNumber,
      description: ledgerRecords.description,
      reference: ledgerRecords.reference,
      currency: ledgerRecords.currency,
      amount: ledgerRecords.amount,
    })
    .from(ledgerRecords)
    .leftJoin(
      purchaseBillLinks,
      eq(purchaseBillLinks.recordId, ledgerRecords.id),
    )
    .leftJoin(
      purchaseShipmentCharges,
      eq(purchaseShipmentCharges.recordId, ledgerRecords.id),
    )
    .where(
      and(
        eq(ledgerRecords.kind, LedgerRecordKind.Expense),
        notVoided(ledgerRecords.id),
        sql`${purchaseBillLinks.id} IS NULL`,
        sql`${purchaseShipmentCharges.id} IS NULL`,
        search
          ? sql`instr(lower(coalesce(${ledgerRecords.recordNumber}, '') || ' ' || ${ledgerRecords.description} || ' ' || ${ledgerRecords.reference}), ${search.toLowerCase()}) > 0`
          : undefined,
      ),
    )
    .orderBy(desc(ledgerRecords.date), desc(ledgerRecords.id))
    .limit(30)
    .all();
}

function shipmentCosts(
  db: LedgerDb,
  orderId: number,
  bills: ReturnType<typeof billsFor>,
) {
  const charges = db
    .select({
      charge: purchaseShipmentCharges,
      record: ledgerRecords,
      voided:
        sql<boolean>`case when ${inVoidPair(ledgerRecords.id)} then 1 else 0 end`.mapWith(
          Boolean,
        ),
    })
    .from(purchaseShipmentCharges)
    .leftJoin(
      ledgerRecords,
      eq(ledgerRecords.id, purchaseShipmentCharges.recordId),
    )
    .where(eq(purchaseShipmentCharges.orderId, orderId))
    .orderBy(asc(purchaseShipmentCharges.id))
    .all()
    .map(({ charge, record, voided }) => ({
      ...charge,
      recordNumber: record?.recordNumber ?? null,
      description: record?.description ?? null,
      excluded: voided || !record || record.kind !== LedgerRecordKind.Expense,
      amountMinor: record ? toMinor(record.amount, record.exchangeRate) : 0,
    }));
  const supplierBillMinor = bills.reduce(
    (sum, { record, voided }) =>
      record && !voided && record.kind === LedgerRecordKind.Expense
        ? sum + toMinor(record.amount, record.exchangeRate)
        : sum,
    0,
  );
  const chargeMinor = charges.reduce(
    (sum, charge) => (charge.excluded ? sum : sum + charge.amountMinor),
    0,
  );
  return {
    charges,
    supplierBillMinor,
    chargeMinor,
    totalMinor: supplierBillMinor + chargeMinor,
  };
}
