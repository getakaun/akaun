import { and, eq } from "drizzle-orm";
import { currencyDecimals } from "$lib/currency.js";
import { LedgerRecordKind, Role } from "$lib/enums.js";
import {
  quantityScale,
  type PurchaseDocument,
  type PurchaseDraft,
} from "$lib/purchase-orders.js";
import { diffRecords, recordAudit, type FieldChange } from "../audit.js";
import {
  contacts,
  ledgerRecords,
  purchaseBillLinks,
  purchaseEvidence,
  purchaseOrderRevisions,
  purchaseOrders,
  purchaseReceipts,
  purchaseShipmentCharges,
} from "../db/schema.js";
import { purchaseOrderEvents } from "../finance/events.js";
import type { LedgerDb } from "../ledger/types.js";
import { getContactRoles } from "../queries/contacts.js";
import { notVoided } from "../queries/void-state.js";
import { nextNumber } from "../running-number.js";
import { runUnitOfWork } from "../unit-of-work.js";
import { renderPurchaseOrderPdf } from "./pdf.js";
import {
  billsFor,
  evaluateMatches,
  findOrder,
  isSupplierPayable,
  purchaseTotal,
  receiptsFor,
  receivingProgress,
  revisionsFor,
  type PurchaseOrder,
} from "./queries.js";
import { lineTotal, units, type PurchaseAction } from "./schema.js";

export class PurchaseRefusal extends Error {
  constructor(
    message: string,
    public readonly status = 409,
  ) {
    super(message);
  }
}

function refuse(message: string, status?: number): never {
  throw new PurchaseRefusal(message, status);
}

function transaction<T>(db: LedgerDb, write: (tx: LedgerDb) => T): T {
  return runUnitOfWork("write", () =>
    db.transaction(write, { behavior: "immediate" }),
  );
}

function current(db: LedgerDb, orderId: number, version?: number) {
  const order = findOrder(db, orderId);
  if (!order) refuse("Purchase order not found.", 404);
  if (version !== undefined && order.version !== version)
    refuse("This purchase order changed. Reload and try again.");
  return order;
}

function supplierDocument(
  db: LedgerDb,
  draft: PurchaseDraft,
): PurchaseDocument {
  const supplier = db
    .select()
    .from(contacts)
    .where(eq(contacts.id, draft.supplierId))
    .get();
  if (!supplier || !getContactRoles(db, supplier.id).includes(Role.Supplier)) {
    refuse("Select an existing supplier.", 400);
  }
  const totalMinor = purchaseTotal(draft);
  if (!Number.isSafeInteger(totalMinor) || totalMinor > 100_000_000_000_000)
    refuse("The order total is too large.", 400);
  return {
    ...draft,
    supplierName: supplier.legalName,
    supplierAddress: supplier.address,
    supplierRegistration: supplier.registrationNo,
    supplierPhone: supplier.phone,
    totalMinor,
  };
}

function publish(
  db: LedgerDb,
  id: number,
  userId: number,
  action: "create" | "update" | "delete",
  changes?: FieldChange[],
) {
  recordAudit(db, {
    recordType: "purchase_order",
    recordId: id,
    userId,
    action,
    changes,
  });
  purchaseOrderEvents.emit("purchase-order-change", { id });
}

export function createPurchaseOrder(
  db: LedgerDb,
  userId: number,
  draft: PurchaseDraft,
) {
  return transaction(db, (tx) => {
    const doc = supplierDocument(tx, draft);
    const row = tx
      .insert(purchaseOrders)
      .values({ supplierId: draft.supplierId, draft })
      .returning({ id: purchaseOrders.id })
      .get();
    publish(tx, row.id, userId, "create", [
      { field: "supplier", before: null, after: doc.supplierName },
    ]);
    return row.id;
  });
}

function updateOrder(
  db: LedgerDb,
  order: PurchaseOrder,
  patch: Partial<PurchaseOrder> = {},
) {
  db.update(purchaseOrders)
    .set({ ...patch, version: order.version + 1 })
    .where(eq(purchaseOrders.id, order.id))
    .run();
}

function validateAmendment(
  db: LedgerDb,
  order: PurchaseOrder,
  draft: PurchaseDraft,
  issued: PurchaseDocument,
) {
  if (
    draft.currency !== issued.currency ||
    draft.supplierId !== order.supplierId
  )
    refuse("An amendment keeps the supplier and currency of the issued order.");
  const receipts = receiptsFor(db, order.id);
  const bills = billsFor(db, order.id);
  const progress = receivingProgress(issued, receipts, bills);
  for (const line of progress) {
    if (!line.accepted && !line.rejected && !line.billed) continue;
    const edited = draft.lines.find((item) => item.key === line.key);
    if (
      !edited ||
      edited.sku !== line.sku ||
      edited.unit !== line.unit ||
      edited.description !== line.description
    ) {
      refuse(
        `Keep the identity of ${line.description}, which already has a receipt or bill.`,
      );
    }
    if (units(edited.quantity, quantityScale) < line.accepted)
      refuse(
        `The revised quantity for ${line.description} cannot be lower than already accepted.`,
      );
  }
  // Preserve stable references even when their receipts were later reversed
  // or their linked bills voided. The original snapshot still describes them.
  const historicalKeys = new Set([
    ...receipts.flatMap((receipt) => receipt.lines.map((line) => line.key)),
    ...bills.flatMap(({ link }) => link.lines.map((line) => line.key)),
  ]);
  for (const line of issued.lines) {
    if (
      historicalKeys.has(line.key) &&
      !draft.lines.some((edited) => edited.key === line.key)
    ) {
      refuse(
        `Keep ${line.description} on the amendment because it has purchasing history.`,
      );
    }
  }
}

export async function issuePurchaseOrder(
  db: LedgerDb,
  orderId: number,
  version: number,
  userId: number,
) {
  const prepared = transaction(db, (tx) => {
    const order = current(tx, orderId);
    if (
      order.status === "issued" &&
      !order.draft &&
      order.version === version + 1
    )
      return null;
    current(tx, orderId, version);
    if (!order.draft || (order.status !== "draft" && order.status !== "issued"))
      refuse("There is no draft to issue.");
    const previous = revisionsFor(tx, orderId)[0];
    const draft = { ...order.draft, supplierId: order.supplierId };
    if (previous) validateAmendment(tx, order, draft, previous.document);
    const document = supplierDocument(tx, draft);
    const revision = (order.issuedRevision ?? 0) + 1;
    // Reserve a number before rendering. A failed render leaves the draft
    // available to retry with that number. The revision becomes public only
    // once its exact PDF bytes and the new state commit together.
    let baseNumber = order.number;
    if (!baseNumber) {
      baseNumber = nextNumber(tx, "purchaseOrder", draft.issueDate);
      while (
        tx
          .select({ id: purchaseOrders.id })
          .from(purchaseOrders)
          .where(eq(purchaseOrders.number, baseNumber))
          .get() ||
        tx
          .select({ revision: purchaseOrderRevisions.revision })
          .from(purchaseOrderRevisions)
          .where(eq(purchaseOrderRevisions.number, baseNumber))
          .get()
      ) {
        baseNumber = nextNumber(tx, "purchaseOrder", draft.issueDate);
      }
      tx.update(purchaseOrders)
        .set({ number: baseNumber })
        .where(eq(purchaseOrders.id, orderId))
        .run();
    }
    const number =
      revision === 1 ? baseNumber : `${baseNumber}-R${revision - 1}`;
    return { document, revision, number };
  });
  if (!prepared) return;
  const pdf = await renderPurchaseOrderPdf(
    db,
    prepared.number,
    prepared.document,
  );
  transaction(db, (tx) => {
    const latest = current(tx, orderId);
    if (
      latest.issuedRevision === prepared.revision &&
      latest.version === version + 1
    )
      return;
    const order = current(tx, orderId, version);
    tx.insert(purchaseOrderRevisions)
      .values({
        orderId,
        revision: prepared.revision,
        number: prepared.number,
        document: prepared.document,
        pdf,
        reason: order.amendmentReason,
      })
      .run();
    updateOrder(tx, order, {
      status: "issued",
      issuedRevision: prepared.revision,
      draft: null,
      amendmentReason: null,
    });
    publish(tx, orderId, userId, "update", [
      {
        field: "issuedRevision",
        before: order.issuedRevision,
        after: prepared.number,
      },
      { field: "reason", before: null, after: order.amendmentReason },
    ]);
  });
}

type Command = Exclude<PurchaseAction, { action: "issue" }>;

export function changePurchaseOrder(
  db: LedgerDb,
  orderId: number,
  version: number,
  userId: number,
  input: Command,
) {
  transaction(db, (tx) => {
    const order = current(tx, orderId, version);
    const issued = revisionsFor(tx, orderId)[0];
    const changes = applyCommand(tx, order, issued, input);
    if (!changes.length) return;
    // The version also covers receiving and matching activity, so a concurrent
    // change cannot make a review or an amendment stale without a conflict.
    const versionAfter = current(tx, orderId).version;
    if (versionAfter === order.version) updateOrder(tx, order);
    publish(tx, orderId, userId, "update", changes);
  });
}

function changed(
  field: string,
  after: unknown,
  before: unknown = null,
): FieldChange[] {
  return [{ field, before, after }];
}

function applyCommand(
  db: LedgerDb,
  order: PurchaseOrder,
  issued: ReturnType<typeof revisionsFor>[number] | undefined,
  input: Command,
): FieldChange[] {
  if (input.action === "save") {
    if (order.status !== "draft" && order.status !== "issued")
      refuse("This purchase order is closed.");
    const draft = input.draft;
    supplierDocument(db, draft);
    if (issued) {
      if (!input.reason) refuse("Enter a reason for the amendment.", 400);
      validateAmendment(db, order, draft, issued.document);
    }
    const changes = diffRecords(order.draft, draft);
    if (input.reason !== (order.amendmentReason ?? ""))
      changes.push(...changed("amendmentReason", input.reason));
    if (changes.length)
      updateOrder(db, order, {
        supplierId: draft.supplierId,
        draft,
        amendmentReason: input.reason || null,
        // An unissued reservation belongs to this issue date. An issued
        // order keeps its base number on every amendment.
        number:
          !issued && order.draft?.issueDate !== draft.issueDate
            ? null
            : order.number,
      });
    return changes;
  }
  if (!issued || order.status === "cancelled")
    refuse("Issue the purchase order first.");
  switch (input.action) {
    case "discard-amendment":
      if (!order.draft) return [];
      updateOrder(db, order, { draft: null, amendmentReason: null });
      return changed("amendmentDraft", "Discarded");
    case "send":
      if (issued.sentAt) return [];
      db.update(purchaseOrderRevisions)
        .set({ sentAt: new Date().toISOString() })
        .where(
          and(
            eq(purchaseOrderRevisions.orderId, order.id),
            eq(purchaseOrderRevisions.revision, issued.revision),
          ),
        )
        .run();
      return changed("sentRevision", issued.number);
    case "close":
    case "cancel": {
      if (order.status !== "issued")
        refuse("Only an open order can be closed or cancelled.");
      if (order.draft) refuse("Discard or issue the amendment first.");
      const { reason } = input;
      if (
        input.action === "cancel" &&
        (receiptsFor(db, order.id).some((r) => !r.reversedAt) ||
          billsFor(db, order.id).length ||
          shipmentChargesExist(db, order.id))
      ) {
        refuse(
          "This order has receipts or linked bills. Close its outstanding balance instead.",
        );
      }
      const status = input.action === "close" ? "closed" : "cancelled";
      updateOrder(db, order, { status, closeReason: reason });
      return [
        ...changed("status", status, order.status),
        ...changed("reason", reason),
      ];
    }
    case "receive": {
      if (order.status !== "issued")
        refuse("Only open orders can receive goods.");
      const progress = receivingProgress(
        issued.document,
        receiptsFor(db, order.id),
        [],
      );
      for (const line of input.lines) {
        const item = progress.find((entry) => entry.key === line.key);
        if (!item) refuse("A receipt line is missing from this revision.");
        if (line.accepted > item.remaining)
          refuse(
            `Accepted quantity for ${item.description} exceeds the outstanding order quantity.`,
          );
      }
      const receipt = db
        .insert(purchaseReceipts)
        .values({
          orderId: order.id,
          revision: issued.revision,
          date: input.date,
          shipment: input.shipment,
          notes: input.notes,
          lines: input.lines,
        })
        .returning({ id: purchaseReceipts.id })
        .get();
      return changed("goodsReceipt", {
        ...receipt,
        date: input.date,
        shipment: input.shipment,
        lines: input.lines,
      });
    }
    case "reverse-receipt": {
      const receipt = receiptsFor(db, order.id).find(
        (entry) => entry.id === input.receiptId,
      );
      if (!receipt || receipt.reversedAt)
        refuse("This receipt is missing or already reversed.");
      db.update(purchaseReceipts)
        .set({
          reversedAt: new Date().toISOString(),
          reversalReason: input.reason,
        })
        .where(eq(purchaseReceipts.id, input.receiptId))
        .run();
      return changed("reversedReceipt", {
        id: receipt.id,
        reason: input.reason,
      });
    }
    case "link-bill":
      return linkBill(db, order, issued.document, input);
    case "unlink-bill": {
      const bill = billsFor(db, order.id).find(
        ({ link }) => link.id === input.linkId,
      );
      if (!bill) refuse("The bill link no longer exists.");
      db.delete(purchaseBillLinks)
        .where(eq(purchaseBillLinks.id, input.linkId))
        .run();
      return changed("unlinkedBill", {
        recordId: bill.link.recordId,
        number: bill.link.invoiceNumber,
        reason: input.reason,
        lines: bill.link.lines,
        clearance: bill.link.clearance?.reason,
      });
    }
    case "link-charge": {
      const record = db
        .select()
        .from(ledgerRecords)
        .where(
          and(
            eq(ledgerRecords.id, input.recordId),
            notVoided(ledgerRecords.id),
          ),
        )
        .get();
      if (!record || record.kind !== LedgerRecordKind.Expense)
        refuse("Select an existing expense record for this charge.");
      refuseIfAlreadyLinked(db, record.id);
      const { kind, shipment } = input;
      db.insert(purchaseShipmentCharges)
        .values({ orderId: order.id, recordId: record.id, kind, shipment })
        .run();
      return changed("linkedCharge", { kind, shipment, recordId: record.id });
    }
    case "unlink-charge": {
      const charge = db
        .delete(purchaseShipmentCharges)
        .where(
          and(
            eq(purchaseShipmentCharges.orderId, order.id),
            eq(purchaseShipmentCharges.id, input.linkId),
          ),
        )
        .returning()
        .get();
      if (!charge) refuse("The charge link no longer exists.");
      return changed("unlinkedCharge", { ...charge, reason: input.reason });
    }
    case "clear-bill": {
      const bills = billsFor(db, order.id);
      const match = evaluateMatches(
        order,
        issued.document,
        receiptsFor(db, order.id),
        bills,
      ).find((item) => item.id === input.linkId);
      const invoice = bills.find(({ link }) => link.id === input.linkId);
      if (
        !match?.issues.length ||
        !invoice ||
        !invoice.record ||
        invoice.voided
      )
        refuse("There is no active payment exception to clear.");
      db.update(purchaseBillLinks)
        .set({ clearance: { key: match.key, reason: input.reason } })
        .where(eq(purchaseBillLinks.id, input.linkId))
        .run();
      return changed("paymentException", {
        recordId: invoice.record.id,
        number: invoice.link.invoiceNumber,
        issues: match.issues,
        reason: input.reason,
      });
    }
  }
}

function linkBill(
  db: LedgerDb,
  order: PurchaseOrder,
  doc: PurchaseDocument,
  input: Extract<Command, { action: "link-bill" }>,
) {
  const payable = db
    .select()
    .from(ledgerRecords)
    .where(
      and(
        eq(ledgerRecords.id, input.recordId),
        notVoided(ledgerRecords.id),
        isSupplierPayable(),
      ),
    )
    .get();
  if (
    !payable ||
    payable.contactId !== order.supplierId ||
    (payable.supplierContactId ?? payable.contactId) !== order.supplierId
  ) {
    refuse("Select an existing payable for this supplier.");
  }
  refuseIfAlreadyLinked(db, input.recordId);
  const invoiceKey = input.invoiceNumber.normalize("NFKC").toLowerCase();
  const duplicates = db
    .select({ recordId: purchaseBillLinks.recordId })
    .from(purchaseBillLinks)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseBillLinks.orderId))
    .innerJoin(ledgerRecords, eq(ledgerRecords.id, purchaseBillLinks.recordId))
    .where(
      and(
        eq(purchaseOrders.supplierId, order.supplierId),
        eq(purchaseBillLinks.invoiceKey, invoiceKey),
        notVoided(ledgerRecords.id),
      ),
    )
    .get();
  if (duplicates)
    refuse(
      "This supplier invoice number is already linked to a purchase order.",
    );
  const lines = input.lines.map((part) => {
    const item = doc.lines.find((line) => line.key === part.key);
    if (!item) refuse("A billed line is missing from this revision.");
    return { ...part, expectedPrice: item.unitPrice };
  });
  const scale = currencyDecimals(doc.currency);
  const allocated = lines.reduce(
    (total, line) => total + lineTotal(line.quantity, line.unitPrice, scale),
    0,
  );
  if (!Number.isSafeInteger(allocated))
    refuse("The allocated invoice total is too large.", 400);
  db.insert(purchaseBillLinks)
    .values({
      orderId: order.id,
      recordId: input.recordId,
      invoiceNumber: input.invoiceNumber,
      invoiceKey,
      lines,
    })
    .run();
  return changed("linkedBill", {
    recordId: input.recordId,
    invoiceNumber: input.invoiceNumber,
    lines,
  });
}

function shipmentChargesExist(db: LedgerDb, orderId: number) {
  return !!db
    .select({ id: purchaseShipmentCharges.id })
    .from(purchaseShipmentCharges)
    .where(eq(purchaseShipmentCharges.orderId, orderId))
    .get();
}

function refuseIfAlreadyLinked(db: LedgerDb, recordId: number) {
  if (
    db
      .select({ id: purchaseBillLinks.id })
      .from(purchaseBillLinks)
      .where(eq(purchaseBillLinks.recordId, recordId))
      .get() ||
    db
      .select({ id: purchaseShipmentCharges.id })
      .from(purchaseShipmentCharges)
      .where(eq(purchaseShipmentCharges.recordId, recordId))
      .get()
  ) {
    refuse("This expense is already linked to a purchase order.");
  }
}

export function deletePurchaseOrder(
  db: LedgerDb,
  id: number,
  version: number,
  userId: number,
) {
  return transaction(db, (tx) => {
    const order = current(tx, id, version);
    if (order.status !== "draft")
      refuse("Only draft purchase orders can be deleted.");
    const attachments = tx
      .select({ key: purchaseEvidence.storageKey })
      .from(purchaseEvidence)
      .where(eq(purchaseEvidence.orderId, id))
      .all();
    publish(tx, id, userId, "delete", changed("number", null, order.number));
    tx.delete(purchaseOrders).where(eq(purchaseOrders.id, id)).run();
    return attachments.map(({ key }) => key);
  });
}

export function addPurchaseEvidence(
  db: LedgerDb,
  id: number,
  userId: number,
  entry: Omit<typeof purchaseEvidence.$inferInsert, "orderId">,
) {
  transaction(db, (tx) => {
    const order = current(tx, id);
    tx.insert(purchaseEvidence)
      .values({ ...entry, orderId: id })
      .run();
    updateOrder(tx, order);
    publish(
      tx,
      id,
      userId,
      "update",
      changed("attachment", {
        kind: entry.kind,
        filename: entry.filename,
        shipment: entry.shipment,
      }),
    );
  });
}

export function removeDraftEvidence(
  db: LedgerDb,
  id: number,
  attachmentId: number,
  userId: number,
) {
  return transaction(db, (tx) => {
    const order = current(tx, id);
    if (order.status !== "draft") refuse("Issued order evidence is retained.");
    const attachment = tx
      .delete(purchaseEvidence)
      .where(
        and(
          eq(purchaseEvidence.orderId, id),
          eq(purchaseEvidence.id, attachmentId),
        ),
      )
      .returning()
      .get();
    if (!attachment) refuse("The attachment no longer exists.", 404);
    updateOrder(tx, order);
    publish(
      tx,
      id,
      userId,
      "update",
      changed("attachment", null, attachment.filename),
    );
    return attachment.storageKey;
  });
}
