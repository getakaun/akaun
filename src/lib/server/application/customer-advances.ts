import { listMovementCandidates } from "../queries/reconciliation.js";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  advanceQuotationConfirmation,
  advanceScheduleWarning,
  projectQuotationAdvance,
  type QuotationAdvanceTotals,
} from "$lib/sales/advance-limits.js";
import { scheduleAmounts } from "$lib/sales/deposit-terms.js";
import {
  AccountSubType,
  AccountType,
  InvoiceStatus,
  LedgerRecordKind,
  QuotationStatus,
} from "$lib/enums.js";
import { customerAdvanceEntries, contacts } from "../db/schema.js";
import { mainCurrencyCode } from "../currency/form.js";
import { fromMinor, toMinor } from "../ledger/money.js";
import type { RecordView } from "../ledger/types.js";
import { getAccount } from "../queries/accounts.js";
import {
  advanceEntry,
  customerAdvances,
} from "../queries/customer-advances.js";
import { getInvoice } from "../queries/invoices.js";
import { getRecord } from "../queries/ledger.js";
import { getQuotation } from "../queries/quotations.js";
import { getSide, settlementIdsForPayment } from "../queries/settlements.js";
import { ensureCustomerAdvancesAccount } from "../services/account-defaults.js";
import { recordAudit } from "../audit.js";
import {
  createRecord,
  voidRecordInTransaction,
  type DeferredEmits,
} from "../services/ledger.js";
import { createSettlements, undoSettlement } from "../services/settlements.js";
import { quotationEvents } from "../finance/events.js";
import { withClosingRefusal } from "./closing-refusal.js";
import {
  actor,
  requireAnyPermissions,
  requirePermissions,
  type AppContext,
} from "./context.js";
import { isoDate, positiveId } from "./records.js";
import { fail, ok, Rollback, type AppResult } from "./result.js";

const posting = {
  requestId: z.string().min(1).max(160),
  date: isoDate,
  amountMinor: positiveId.max(Math.floor(Number.MAX_SAFE_INTEGER / 100)),
};
export const receiveAdvanceSchema = z.object({
  ...posting,
  kind: z.literal("receipt"),
  contactId: positiveId,
  bankAccountId: positiveId,
  quoteId: positiveId.optional(),
  reference: z.string().trim().max(200).default(""),
  method: z.string().trim().max(80).optional(),
  confirmNew: z.boolean().optional(),
  confirmQuoteOverage: z.boolean().optional(),
});
export const advanceActionSchema = z.discriminatedUnion("kind", [
  receiveAdvanceSchema,
  z.object({
    ...posting,
    kind: z.literal("application"),
    advanceRecordId: positiveId,
    invoiceId: positiveId,
  }),
  z.object({
    ...posting,
    kind: z.literal("refund"),
    advanceRecordId: positiveId,
    bankAccountId: positiveId,
  }),
  z.object({
    kind: z.literal("reverse"),
    recordId: positiveId,
    reason: z.string().trim().min(10).max(2000),
  }),
  z.object({
    kind: z.literal("link"),
    recordId: positiveId,
    quoteId: positiveId.nullable(),
    reason: z.string().trim().min(10).max(2000),
    confirmQuoteOverage: z.boolean().optional(),
  }),
]);
export type AdvanceReceiptInput = z.output<typeof receiveAdvanceSchema>;
type AdvancePosting = Exclude<
  z.output<typeof advanceActionSchema>,
  { kind: "reverse" | "link" }
>;
type AdvanceAction = z.output<typeof advanceActionSchema>;

function refuse(reason: string): never {
  throw new Rollback(fail("REFUSED", reason));
}

export function advanceTransaction<T>(
  ctx: AppContext,
  work: (emits: DeferredEmits) => T,
): AppResult<T> {
  const emits: DeferredEmits = [];
  return withClosingRefusal(() => {
    try {
      const value = ctx.db.transaction(() => work(emits), {
        behavior: "immediate",
      });
      for (const emit of emits) emit();
      return ok(value);
    } catch (error) {
      if (error instanceof Rollback) return error.failure;
      throw error;
    }
  });
}

function notifyQuote(
  ctx: AppContext,
  quoteId: number | null,
  emits: DeferredEmits,
) {
  if (!quoteId) return;
  emits.push(() => {
    const item = getQuotation(ctx.db, quoteId);
    if (item) quotationEvents.emit("quotation-update", { item });
  });
}

function validateQuote(
  ctx: AppContext,
  quoteId: number,
  contactId: number,
  currency: string,
) {
  const quote = getQuotation(ctx.db, quoteId);
  if (
    !quote ||
    quote.contactId !== contactId ||
    quote.currency !== currency ||
    quote.exchangeRate !== 1 ||
    ![QuotationStatus.Accepted, QuotationStatus.Converted].some(
      (status) => status === quote.status,
    )
  )
    refuse(
      "Choose an accepted quotation in the book currency for this customer.",
    );
  return quote;
}

type Quotation = NonNullable<ReturnType<typeof getQuotation>>;

function quoteAdvanceTotals(
  ctx: AppContext,
  quote: Quotation,
): QuotationAdvanceTotals {
  const totalMinor = quote.documentTotalMinor;
  const schedule = quote.depositTerms && scheduleAmounts(totalMinor, quote.depositTerms);
  return {
    currency: quote.currency,
    totalMinor,
    scheduledMinor: schedule && schedule.ok ? schedule.advanceMinor : null,
    receivedMinor: customerAdvances(ctx.db, { quoteId: quote.id }).reduce(
      (total, advance) => total + advance.receivedMinor - advance.refundedMinor,
      0,
    ),
  };
}

export function readQuoteAdvanceTotals(
  ctx: AppContext,
  quoteId: number,
): AppResult<QuotationAdvanceTotals> {
  const denied = requirePermissions(ctx, ["quotations.read", "records.read"]);
  if (denied) return denied;
  const quote = getQuotation(ctx.db, quoteId);
  if (!quote) return fail("NOT_FOUND", "That quotation no longer exists.");
  return ok(quoteAdvanceTotals(ctx, quote));
}

export type AdvanceWriteRecord = RecordView & { advanceWarning?: string };

function checkQuoteAdvance(
  ctx: AppContext,
  quote: Quotation,
  amountMinor: number,
  confirmed?: boolean,
) {
  const projection = projectQuotationAdvance(
    quoteAdvanceTotals(ctx, quote),
    amountMinor,
  );
  if (projection.overQuotation && !confirmed)
    throw new Rollback({
      ...fail("CONFLICT", advanceQuotationConfirmation),
      issues: [
        {
          code: "custom",
          path: ["confirmQuoteOverage"],
          message: advanceQuotationConfirmation,
        },
      ],
    });
  return projection;
}

function checkBank(ctx: AppContext, bankAccountId: number) {
  const account = getAccount(ctx.db, bankAccountId);
  if (
    !account ||
    !account.postingEligible ||
    account.type !== AccountType.Asset ||
    ![AccountSubType.Bank, AccountSubType.Cash, AccountSubType.Wallet].some(
      (subType) => subType === account.subType,
    )
  )
    refuse("Choose an active bank or cash account for the advance.");
}

/** The caller owns the transaction, including any statement match. */
export function postAdvanceInTransaction(
  ctx: AppContext,
  input: AdvancePosting,
  emits: DeferredEmits,
): AdvanceWriteRecord {
  const { db } = ctx;
  const request = JSON.stringify(
    input.kind === "receipt"
      ? { ...input, confirmNew: undefined, confirmQuoteOverage: undefined }
      : input,
  );
  const earlier = db
    .select()
    .from(customerAdvanceEntries)
    .where(eq(customerAdvanceEntries.requestId, input.requestId))
    .get();
  if (earlier) {
    if (earlier.request !== request)
      refuse("This request was already used with different payment details.");
    return getRecord(db, earlier.recordId)!;
  }

  const { kind, date, amountMinor } = input;
  const amount = fromMinor(amountMinor);
  if (toMinor(amount, 1) !== amountMinor)
    refuse("The amount exceeds the ledger's exact precision.");
  const userId = actor(ctx);
  const currency = mainCurrencyCode(db);
  let contactId: number;
  let quoteId: number | null;
  let sourceMovementId: number | null = null;
  let controlAccountId: number;
  let otherAccountId: number;
  let invoiceMovementId: number | null = null;
  let description: string;
  let projection: ReturnType<typeof projectQuotationAdvance> | undefined;

  if (kind === "receipt") {
    checkBank(ctx, input.bankAccountId);
    contactId = input.contactId;
    if (
      !db
        .select({ id: contacts.id })
        .from(contacts)
        .where(eq(contacts.id, contactId))
        .get()
    )
      refuse("Choose an existing customer.");
    quoteId = input.quoteId ?? null;
    const quote =
      quoteId === null ? null : validateQuote(ctx, quoteId, contactId, currency);
    if (
      !input.confirmNew &&
      listMovementCandidates(db, [input.bankAccountId], date, date).some(
        (candidate) => {
          if (
            candidate.kind !== LedgerRecordKind.Payment ||
            candidate.amountMinor !== amountMinor ||
            getRecord(db, candidate.recordId)?.contactId !== contactId
          ) return false;
          if (quoteId === null) return true;
          const existingQuoteId = advanceEntry(db, candidate.recordId)?.quoteId ?? null;
          return existingQuoteId === null || existingQuoteId === quoteId;
        },
      )
    )
      throw new Rollback(
        fail(
          "CONFLICT",
          "A payment for this customer already has the same date, account and amount. Review it, or confirm this is a separate payment.",
        ),
      );
    if (quote)
      projection = checkQuoteAdvance(
        ctx,
        quote,
        amountMinor,
        input.confirmQuoteOverage,
      );
    const control = ensureCustomerAdvancesAccount(db, userId, emits);
    if (!control.ok) refuse(control.reason);
    controlAccountId = control.value;
    otherAccountId = input.bankAccountId;
    description = "Refundable customer advance";
  } else {
    const source = advanceEntry(db, input.advanceRecordId);
    const record = getRecord(db, input.advanceRecordId);
    if (
      !source ||
      source.kind !== "receipt" ||
      !record ||
      record.voidedByRecordId !== null ||
      record.contactId === null ||
      record.currency !== currency
    )
      refuse("Choose an active advance for this customer.");
    if (date < record.date)
      refuse("Use a date on or after the original advance.");
    const side = getSide(db, source.controlMovementId);
    if (!side || amountMinor > Math.abs(side.amountMinor) - side.settledMinor)
      refuse("The amount exceeds the unapplied advance.");
    sourceMovementId = side.movementId;
    controlAccountId = side.accountId;
    contactId = record.contactId;
    quoteId = source.quoteId;
    if (kind === "refund") {
      checkBank(ctx, input.bankAccountId);
      otherAccountId = input.bankAccountId;
      description = "Customer advance refund";
    } else {
      const invoice = getInvoice(db, input.invoiceId);
      if (
        !invoice ||
        invoice.status === InvoiceStatus.Cancelled ||
        invoice.status === InvoiceStatus.Draft ||
        !invoice.owedMovementId ||
        invoice.contactId !== contactId ||
        invoice.currency !== currency ||
        invoice.exchangeRate !== 1
      )
        refuse(
          "Choose a posted invoice in the book currency for this customer.",
        );
      if (date < invoice.issueDate)
        refuse("Use a date on or after the invoice date.");
      if (amountMinor > invoice.outstandingMinor)
        refuse("The amount exceeds the balance due.");
      const owed = getSide(db, invoice.owedMovementId);
      if (
        !owed ||
        getAccount(db, owed.accountId)?.subType !== AccountSubType.Receivable
      )
        refuse("The invoice has no eligible receivable movement.");
      invoiceMovementId = owed.movementId;
      otherAccountId = owed.accountId;
      description = `Customer advance applied to ${invoice.invoiceNumber}`;
    }
  }

  const signedControl = kind === "receipt" ? -amountMinor : amountMinor;
  const created = createRecord(
    db,
    userId,
    {
      kind: "journal",
      storedKind:
        kind === "application"
          ? LedgerRecordKind.Journal
          : LedgerRecordKind.Payment,
      contactId,
      currency,
      exchangeRate: 1,
      date,
      amount,
      description,
      reference: kind === "receipt" ? input.reference : undefined,
      movements: [
        { accountId: controlAccountId, amountMinor: signedControl },
        { accountId: otherAccountId, amountMinor: -signedControl },
      ],
    },
    emits,
    undefined,
    true,
  );
  if (!created.ok) refuse(created.reason);
  const record = created.value;
  const controlMovementId = record.movements.find(
    (move) => move.accountId === controlAccountId,
  )!.id;
  const otherMovementId = record.movements.find(
    (move) => move.accountId === otherAccountId,
  )!.id;

  db.insert(customerAdvanceEntries)
    .values({
      recordId: record.id,
      kind,
      advanceRecordId: kind === "receipt" ? null : input.advanceRecordId,
      quoteId: kind === "receipt" ? quoteId : null,
      invoiceId: kind === "application" ? input.invoiceId : null,
      controlMovementId,
      requestId: input.requestId,
      request,
      method: kind === "receipt" ? input.method : null,
    })
    .run();
  if (sourceMovementId !== null) {
    const consumed = createSettlements(
      db,
      userId,
      controlMovementId,
      [{ owedMovementId: sourceMovementId, amountMinor }],
      emits,
      controlAccountId,
    );
    if (!consumed.ok) refuse(consumed.reason);
  }
  if (invoiceMovementId !== null) {
    const applied = createSettlements(
      db,
      userId,
      otherMovementId,
      [{ owedMovementId: invoiceMovementId, amountMinor }],
      emits,
      otherAccountId,
    );
    if (!applied.ok) refuse(applied.reason);
  }
  recordAudit(db, {
    recordType: "record",
    recordId: record.id,
    userId,
    action: "update",
    changes: [
      {
        field: "customerAdvance",
        before: null,
        after: {
          kind,
          quoteId,
          sourceMovementId,
          invoiceMovementId,
          ...(projection?.overQuotation ? { confirmedQuoteOverage: true } : {}),
        },
      },
    ],
    deferredEmits: emits,
  });
  notifyQuote(ctx, quoteId, emits);
  const saved = getRecord(db, record.id)!;
  return projection?.overSchedule
    ? { ...saved, advanceWarning: advanceScheduleWarning }
    : saved;
}

export function runAdvanceAction(ctx: AppContext, input: AdvanceAction): AppResult<AdvanceWriteRecord> {
  if (input.kind === "link") {
    const denied = requirePermissions(ctx, [
      "records.read",
      "records.update",
      "quotations.read",
    ]);
    if (denied) return denied;
    return advanceTransaction<AdvanceWriteRecord>(ctx, (emits) => {
      const { db } = ctx;
      const entry = advanceEntry(db, input.recordId);
      const balance = customerAdvances(db, { recordId: input.recordId })[0];
      if (
        !entry ||
        !balance ||
        balance.contactId === null ||
        balance.appliedMinor > 0 ||
        balance.unappliedMinor <= 0
      )
        refuse(
          "Choose an advance with available funds. Unapply any amounts before changing the quotation.",
        );
      if (input.quoteId === entry.quoteId)
        return getRecord(db, entry.recordId)!;
      const projection =
        input.quoteId === null
          ? null
          : checkQuoteAdvance(
              ctx,
              validateQuote(ctx, input.quoteId, balance.contactId, balance.currency),
              balance.receivedMinor - balance.refundedMinor,
              input.confirmQuoteOverage,
            );
      db.update(customerAdvanceEntries)
        .set({ quoteId: input.quoteId })
        .where(eq(customerAdvanceEntries.recordId, entry.recordId))
        .run();
      recordAudit(db, {
        recordType: "record",
        recordId: entry.recordId,
        userId: actor(ctx),
        action: "update",
        changes: [
          {
            field: "advanceQuotationId",
            before: entry.quoteId,
            after: input.quoteId,
          },
          { field: "reason", before: null, after: input.reason },
          ...(projection?.overQuotation
            ? [{ field: "confirmedQuoteOverage", before: null, after: true }]
            : []),
        ],
        deferredEmits: emits,
      });
      notifyQuote(ctx, entry.quoteId, emits);
      notifyQuote(ctx, input.quoteId, emits);
      const record = getRecord(db, entry.recordId)!;
      return projection?.overSchedule
        ? { ...record, advanceWarning: advanceScheduleWarning }
        : record;
    });
  }
  if (input.kind === "reverse") {
    const denied =
      requirePermissions(ctx, ["records.create", "records.read"]) ??
      requireAnyPermissions(ctx, [
        ["records.void"],
        ["records.correctAllocations"],
        ["records.delete"],
      ]);
    if (denied) return denied;
    return advanceTransaction(ctx, (emits) => {
      const { db } = ctx;
      const entry = advanceEntry(db, input.recordId);
      const record = getRecord(db, input.recordId);
      if (!entry || !record || record.voidedByRecordId !== null)
        refuse("That advance transaction is unavailable or already reversed.");
      const permission =
        entry.kind === "application"
          ? requireAnyPermissions(ctx, [
              ["records.correctAllocations"],
              ["records.delete"],
            ])
          : requirePermissions(ctx, ["records.void"]);
      if (permission) throw new Rollback(permission);
      if (entry.kind !== "receipt") {
        for (const movement of record.movements) {
          for (const settlementId of settlementIdsForPayment(db, movement.id)) {
            const undone = undoSettlement(
              db,
              settlementId,
              actor(ctx),
              emits,
              input.reason,
              false,
              true,
            );
            if (!undone.ok) refuse(undone.reason);
          }
        }
      }
      const result = voidRecordInTransaction(
        db,
        record.id,
        actor(ctx),
        input.reason,
        emits,
        undefined,
        "customer-advance",
      );
      if (!result.ok) refuse(result.reason);
      const quoteId =
        entry.advanceRecordId === null
          ? entry.quoteId
          : (advanceEntry(db, entry.advanceRecordId)?.quoteId ?? null);
      notifyQuote(ctx, quoteId, emits);
      return result.value.reversal;
    });
  }
  const denied = requirePermissions(ctx, [
    "records.create",
    ...(input.kind === "application" ? (["invoices.read"] as const) : []),
    ...(input.kind === "receipt" && input.quoteId
      ? (["quotations.read"] as const)
      : []),
  ]);
  if (denied) return denied;
  return advanceTransaction(ctx, (emits) =>
    postAdvanceInTransaction(ctx, input, emits),
  );
}

export function invoiceAdvances(ctx: AppContext, invoiceId: number) {
  const invoice = getInvoice(ctx.db, invoiceId);
  if (
    !invoice?.contactId ||
    invoice.currency !== mainCurrencyCode(ctx.db) ||
    invoice.exchangeRate !== 1
  )
    return [];
  return customerAdvances(ctx.db, { contactId: invoice.contactId })
    .filter(
      (advance) =>
        advance.unappliedMinor > 0 ||
        advance.activity.some((item) => item.invoiceId === invoiceId),
    )
    .sort(
      (left, right) =>
        Number(
          right.quoteId !== null && right.quoteId === invoice.sourceQuotationId,
        ) -
        Number(
          left.quoteId !== null && left.quoteId === invoice.sourceQuotationId,
        ),
    );
}
