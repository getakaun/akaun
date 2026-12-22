import { eq, inArray, or, sql } from "drizzle-orm";
import { AccountSubType, AccountType, LedgerRecordKind } from "$lib/enums.js";
import { DEFAULT_LAYOUT_KEY, isLayoutKey } from "$lib/pdf/layout-catalog.js";
import { DEFAULT_PDF_THEME_COLOR } from "$lib/pdf/theme-presets.js";
import { localToday } from "$lib/local-date.js";
import {
  contacts,
  invoices,
  paymentReceipts,
  quotations,
} from "../db/schema.js";
import type { LedgerDb, RecordView } from "../ledger/types.js";
import { getRecord } from "../queries/ledger.js";
import {
  advanceEntry,
  customerAdvances,
} from "../queries/customer-advances.js";
import { settlementsForRecord } from "../queries/settlements.js";
import { getSetting, SETTING_KEYS } from "../settings.js";
import { nextNumber } from "../running-number.js";
import { recordAudit } from "../audit.js";
import { actor, requirePermissions, type AppContext } from "./context.js";
import { advanceTransaction } from "./customer-advances.js";
import { fail, Rollback } from "./result.js";
import { checkVersion, recordVersion } from "./version.js";

export function getPaymentReceipt(db: LedgerDb, recordId: number) {
  return db
    .select()
    .from(paymentReceipts)
    .where(eq(paymentReceipts.recordId, recordId))
    .get();
}

export function isReceiptLetterheadInUse(db: LedgerDb, path: string): boolean {
  return (
    db
      .select({ id: paymentReceipts.recordId })
      .from(paymentReceipts)
      .where(
        sql`json_extract(${paymentReceipts.snapshot}, '$.letterheadPath') = ${path}`,
      )
      .get() !== undefined
  );
}

export function receiptFunding(record: RecordView) {
  if (
    record.kind !== LedgerRecordKind.Payment ||
    !record.contactId ||
    record.voidedByRecordId !== null ||
    record.reversesRecordId !== null
  )
    return null;
  return (
    record.movements.find(
      (move) =>
        move.accountType === AccountType.Asset &&
        move.amountMinor > 0 &&
        (move.accountSubType === AccountSubType.Cash ||
          move.accountSubType === AccountSubType.Bank ||
          move.accountSubType === AccountSubType.Wallet),
    ) ?? null
  );
}

export function canIssueReceipt(db: LedgerDb, record: RecordView) {
  const funding = receiptFunding(record);
  if (!funding) return false;
  return (
    advanceEntry(db, record.id)?.kind === "receipt" ||
    record.movements.some(
      (move) =>
        move.accountSubType === AccountSubType.Receivable &&
        move.amountMinor === -funding.amountMinor,
    )
  );
}

export function issuePaymentReceipt(
  ctx: AppContext,
  recordId: number,
  method?: string,
  expectedVersion?: string,
) {
  const denied = requirePermissions(ctx, ["records.read", "records.create"]);
  if (denied) return denied;
  return advanceTransaction(ctx, (emits) => {
    const { db } = ctx;
    const existing = getPaymentReceipt(db, recordId);
    if (existing)
      return {
        receiptNumber: existing.receiptNumber,
        issueDate: existing.issueDate,
      };

    const record = getRecord(db, recordId);
    const funding = record && receiptFunding(record);
    if (!record || !funding || !canIssueReceipt(db, record))
      throw new Rollback(
        fail("REFUSED", "Choose a posted incoming payment for one customer."),
      );
    if (expectedVersion !== undefined) {
      const stale = checkVersion(recordVersion(db, recordId), expectedVersion);
      if (stale) throw new Rollback(stale);
    }

    const customer = db
      .select({
        name: contacts.legalName,
        address: contacts.address,
        registrationNo: contacts.registrationNo,
        phone: contacts.phone,
      })
      .from(contacts)
      .where(eq(contacts.id, record.contactId!))
      .get();
    const companyName = getSetting(db, SETTING_KEYS.companyName)?.trim();
    if (!companyName || !customer?.name.trim())
      throw new Rollback(
        fail(
          "REFUSED",
          "Set the legal business name in Settings and confirm the customer name before issuing a receipt.",
        ),
      );
    const advance = advanceEntry(db, record.id);
    const quote = advance?.quoteId
      ? db
          .select({ number: quotations.quotationNumber })
          .from(quotations)
          .where(eq(quotations.id, advance.quoteId))
          .get()
      : null;
    const otherRecords = settlementsForRecord(db, recordId).map(
      (item) => item.otherRecordId,
    );
    const advanceInvoiceIds =
      advance?.kind === "receipt"
        ? (customerAdvances(db, { recordId })[0]?.activity.flatMap(
            (entry) => entry.invoiceId ?? [],
          ) ?? [])
        : [];
    const invoiceNumbers =
      otherRecords.length || advanceInvoiceIds.length
        ? db
            .select({ number: invoices.invoiceNumber })
            .from(invoices)
            .where(
              or(
                inArray(invoices.ledgerRecordId, otherRecords),
                inArray(invoices.id, advanceInvoiceIds),
              ),
            )
            .orderBy(invoices.id)
            .all()
            .map(({ number }) => number)
        : [];
    const color = getSetting(db, SETTING_KEYS.pdfThemeColor);
    const layoutKey = getSetting(
      db,
      quote
        ? SETTING_KEYS.pdfQuotationLayoutKey
        : SETTING_KEYS.pdfInvoiceLayoutKey,
    );
    const letterheadPath =
      getSetting(db, SETTING_KEYS.pdfHeader) === "letterhead"
        ? getSetting(db, SETTING_KEYS.companyLetterheadPath) || undefined
        : undefined;
    const issueDate = localToday();
    const receiptNumber = nextNumber(db, "receipt", issueDate);
    db.insert(paymentReceipts)
      .values({
        recordId,
        receiptNumber,
        issueDate,
        issuedBy: actor(ctx),
        snapshot: {
          version: 1,
          companyName,
          companyAddress: getSetting(db, SETTING_KEYS.companyAddress) ?? "",
          companyRegistrationNo:
            getSetting(db, SETTING_KEYS.companyRegistrationNo) ?? "",
          color:
            color && /^#[\da-f]{6}$/i.test(color)
              ? color
              : DEFAULT_PDF_THEME_COLOR,
          layoutKey: isLayoutKey(layoutKey) ? layoutKey : DEFAULT_LAYOUT_KEY,
          letterheadPath,
          customerName: customer.name,
          customerAddress: customer.address,
          customerRegistrationNo: customer.registrationNo,
          customerPhone: customer.phone,
          paymentDate: record.date,
          currency: record.currency,
          amountMinor: funding.amountMinor,
          method:
            method ||
            advance?.method ||
            (funding.accountSubType === AccountSubType.Cash
              ? "Cash"
              : "Unspecified"),
          reference:
            record.reference || record.recordNumber || String(record.id),
          purpose: advance
            ? "Advance payment"
            : record.description || "Customer payment",
          quoteNumber: quote?.number ?? null,
          invoiceNumbers,
        },
      })
      .run();
    recordAudit(db, {
      recordType: "record",
      recordId,
      userId: actor(ctx),
      action: "update",
      changes: [
        { field: "paymentReceipt", before: null, after: receiptNumber },
      ],
      deferredEmits: emits,
    });
    return { receiptNumber, issueDate };
  });
}
