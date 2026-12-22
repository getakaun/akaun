import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractText, getDocumentProxy } from "unpdf";
import { DefaultAccountPurpose, StatementDirection } from "$lib/enums.js";
import {
  scheduleAmounts,
  scheduleFromPreset,
  type PaymentSchedule,
} from "$lib/sales/deposit-terms.js";
import { LEAF_PERMISSIONS } from "$lib/permissions/catalog.js";
import * as schema from "../db/schema.js";
import { localsFor } from "../permissions/test-locals.js";
import { seedAccounts } from "../db/seed-accounts.js";
import { accountDefaultId } from "../services/account-defaults.js";
import { customerAdvances } from "../queries/customer-advances.js";
import { getInvoice } from "../queries/invoices.js";
import { getRecord } from "../queries/ledger.js";
import {
  createQuotation as insertQuotation,
  getQuotation,
} from "../queries/quotations.js";
import {
  accountTotalsUpTo,
  balanceSheetReport,
  profitLossReport,
} from "../queries/reports.js";
import { listLineAllocations } from "../queries/reconciliation.js";
import { outstandingAgeing } from "../queries/settlements.js";
import { salesPdfData } from "../pdf/sales-pdf.js";
import { renderPaymentReceipt } from "../pdf/payment-receipt.js";
import { SETTING_KEYS, setSetting } from "../settings.js";
import {
  changePaymentSchedulePreset,
  paymentSchedulePresets,
} from "../sales/payment-schedule-presets.js";
import { undoSettlement } from "../services/settlements.js";
import {
  getPaymentReceipt,
  isReceiptLetterheadInUse,
  issuePaymentReceipt,
} from "./payment-receipts.js";
import { createAdvanceFromLine, setMovementMatches } from "./reconciliation.js";
import { createRecord, updateRecord } from "./records.js";
import {
  convertQuotation,
  createInvoice,
  createQuotation,
  issueInvoice,
  reviseQuotation,
  setQuotationStatus,
  updateQuotation,
  voidInvoice,
} from "./sales.js";
import {
  readQuoteAdvanceTotals,
  runAdvanceAction,
} from "./customer-advances.js";
import type { AppContext } from "./context.js";

function value<T>(
  result: { ok: true; value: T } | { ok: false; reason: string },
): T {
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

let sqlite: Database;
let db: AppContext["db"];
let ctx: AppContext;
let bank: number;
let sales: number;
let receivable: number;
let customer: number;
const depositDate = "2026-10-10";
const saleDate = "2026-10-20";

beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "drizzle" });
  sqlite.exec("PRAGMA foreign_keys = ON");
  db.insert(schema.users)
    .values({
      id: 1,
      username: "owner",
      email: "owner@example.invalid",
      passwordHash: "fixture",
    })
    .run();
  ctx = { db, locals: localsFor(LEAF_PERMISSIONS) };
  seedAccounts(db);
  bank = accountDefaultId(db, DefaultAccountPurpose.EverydayTransaction)!;
  sales = accountDefaultId(db, DefaultAccountPurpose.SalesRevenue)!;
  receivable = accountDefaultId(db, DefaultAccountPurpose.Receivable)!;
  customer = db
    .insert(schema.contacts)
    .values({
      entityType: 2,
      legalName: "Customer Example",
      address: "12 Jalan Contoh, 11900 Bayan Lepas",
      registrationNo: "202001000001",
      phone: "04-1234567",
    })
    .returning()
    .get()!.id;
  setSetting(db, SETTING_KEYS.currencyCode, "MYR");
  setSetting(db, SETTING_KEYS.companyName, "Example Manufacturing");
});

afterEach(() => sqlite.close());

function receive(quoteId?: number) {
  return value(
    runAdvanceAction(ctx, {
      kind: "receipt",
      contactId: customer,
      bankAccountId: bank,
      requestId: "deposit",
      quoteId,
      date: depositDate,
      amountMinor: 30_000,
      reference: "TRANSFER-300",
      method: "Bank transfer",
    }),
  );
}

function invoice() {
  const draft = value(
    createInvoice(ctx, {
      issueDate: saleDate,
      contactId: customer,
      currency: "MYR",
      lines: [
        { description: "Manufacturing order", quantity: 1, unitPrice: 1000 },
      ],
    }),
  ).invoice;
  return value(issueInvoice(ctx, draft.id, { incomeAccountId: sales })).invoice;
}

function matchLine() {
  const statement = db
    .insert(schema.bankStatements)
    .values({
      accountId: bank,
      originalFilename: "bank.csv",
      storedFilePath: "fixture",
    })
    .returning()
    .get()!;
  return db
    .insert(schema.bankStatementLines)
    .values({
      statementId: statement.id,
      date: depositDate,
      description: "TRANSFER-300",
      amount: 300,
      direction: StatementDirection.In,
    })
    .returning()
    .get()!.id;
}

describe("quotation payment milestones", () => {
  const schedule: PaymentSchedule = {
    milestones: [
      {
        label: "Refundable deposit",
        kind: "percent",
        value: 3_000,
        due: { kind: "acceptance" },
      },
      {
        label: "Proof approval",
        kind: "percent",
        value: 3_000,
        due: { kind: "event" },
      },
    ],
    balanceDueDate: null,
  };
  const draftFields = {
    issueDate: depositDate,
    currency: "MYR",
    lines: [
      { description: "Manufacturing order", quantity: 1, unitPrice: 1000 },
    ],
  };
  const branding = {
    companyName: "",
    companyAddress: "",
    companyRegistrationNo: "",
  };

  function saveProductionPreset() {
    const saved = changePaymentSchedulePreset(db, 1, {
      kind: "save",
      id: "",
      name: " 30 / 30 / 40 ",
      milestones: schedule.milestones,
    });
    if (!saved.ok) throw new Error(saved.error);
    return paymentSchedulePresets(db).find((preset) => preset.id === saved.id)!;
  }

  it("copies a named preset into a quotation and preserves the quote through preset changes", () => {
    expect(paymentSchedulePresets(db)).toEqual([]);
    const preset = saveProductionPreset();
    expect(preset).toMatchObject({
      name: "30 / 30 / 40",
      milestones: schedule.milestones,
      currency: null,
      revision: 1,
    });
    const selection = { id: preset.id, revision: preset.revision };
    const quote = value(
      createQuotation(ctx, {
        ...draftFields,
        contactId: customer,
        paymentSchedulePreset: selection,
      }),
    ).quotation;

    const fixed = { ...preset.milestones[1], kind: "fixed", value: 20_000 };
    expect(
      changePaymentSchedulePreset(db, 1, {
        kind: "save",
        id: preset.id,
        name: "Percentage and fixed",
        milestones: [preset.milestones[0], fixed],
      }),
    ).toMatchObject({ ok: true, id: preset.id });
    const [updated] = paymentSchedulePresets(db);
    expect(updated).toMatchObject({
      currency: "MYR",
      milestones: [preset.milestones[0], fixed],
      revision: 2,
    });
    expect(
      createQuotation(ctx, {
        ...draftFields,
        paymentSchedulePreset: selection,
      }),
    ).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(
      updateQuotation(ctx, quote.id, {
        paymentSchedulePreset: selection,
      }),
    ).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(
      changePaymentSchedulePreset(db, 1, { kind: "remove", id: preset.id }).ok,
    ).toBe(true);
    expect(paymentSchedulePresets(db)).toEqual([]);
    expect(getQuotation(db, quote.id)?.depositTerms).toEqual(
      scheduleFromPreset(preset),
    );
    expect(
      value(updateQuotation(ctx, quote.id, { notes: "Updated draft" }))
        .quotation.depositTerms,
    ).toEqual(scheduleFromPreset(preset));
  });

  it("replaces and removes a draft schedule without changing its presets", () => {
    const original = saveProductionPreset();
    const quote = value(
      createQuotation(ctx, {
        ...draftFields,
        contactId: customer,
        paymentSchedulePreset: { id: original.id, revision: original.revision },
      }),
    ).quotation;

    const saved = changePaymentSchedulePreset(db, 1, {
      kind: "save",
      id: "",
      name: "Deposit only",
      milestones: [schedule.milestones[0]],
    });
    if (!saved.ok) throw new Error(saved.error);
    const replacement = paymentSchedulePresets(db).find(
      (preset) => preset.id === saved.id,
    )!;
    const selection = { id: replacement.id, revision: replacement.revision };

    expect(
      value(updateQuotation(ctx, quote.id, { paymentSchedulePreset: selection }))
        .quotation.depositTerms,
    ).toEqual(scheduleFromPreset(replacement));
    expect(getQuotation(db, quote.id)?.depositTerms).toEqual(
      scheduleFromPreset(replacement),
    );
    expect(
      value(updateQuotation(ctx, quote.id, { paymentSchedulePreset: null }))
        .quotation.depositTerms,
    ).toBeNull();
    expect(getQuotation(db, quote.id)?.depositTerms).toBeNull();
    expect(paymentSchedulePresets(db)).toEqual(
      expect.arrayContaining([original, replacement]),
    );
  });

  it("validates preset names, percentages and reusable due terms", () => {
    const input = {
      kind: "save",
      id: "",
      name: "Production",
      milestones: schedule.milestones,
    } as const;
    expect(changePaymentSchedulePreset(db, 1, input).ok).toBe(true);
    expect(
      changePaymentSchedulePreset(db, 1, { ...input, name: "production" }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      changePaymentSchedulePreset(db, 1, {
        ...input,
        name: "Overscheduled",
        milestones: [
          schedule.milestones[0],
          { ...schedule.milestones[1], value: 8_000 },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error: "Milestone percentages cannot add up to more than 100%.",
    });
    expect(
      changePaymentSchedulePreset(db, 1, {
        ...input,
        name: "Dated",
        milestones: [
          { ...schedule.milestones[0], due: { kind: "date", date: saleDate } },
        ],
      }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(paymentSchedulePresets(db)).toHaveLength(1);
  });

  it("saves, prints and revises a 30/30/40 schedule without posting expected payments", () => {
    const preset = saveProductionPreset();
    const draft = value(
      createQuotation(ctx, { ...draftFields, contactId: customer }),
    ).quotation;
    expect(
      createQuotation(ctx, { ...draftFields, depositTerms: schedule }),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(
      updateQuotation(ctx, draft.id, { depositTerms: schedule }),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    const quote = value(
      updateQuotation(ctx, draft.id, {
        paymentSchedulePreset: { id: preset.id, revision: preset.revision },
      }),
    ).quotation;
    expect(quote.depositTerms).toEqual(scheduleFromPreset(preset));
    expect(scheduleAmounts(quote.documentTotalMinor, schedule)).toMatchObject({
      ok: true,
      advanceMinor: 60_000,
      balanceMinor: 40_000,
      milestones: [{ amountMinor: 30_000 }, { amountMinor: 30_000 }],
    });
    const printed = salesPdfData("quotation", quote, branding).document.terms;
    expect(printed).toContain(
      "Refundable deposit · On acceptance · 300.00 MYR",
    );
    expect(printed).toContain("Proof approval · At milestone · 300.00 MYR");
    expect(printed).toContain("Final balance · On delivery · 400.00 MYR");

    value(setQuotationStatus(ctx, quote.id, "sent"));
    for (const selection of [{ id: preset.id, revision: preset.revision }, null]) {
      expect(
        updateQuotation(ctx, quote.id, { paymentSchedulePreset: selection }),
      ).toMatchObject({ ok: false, code: "REFUSED" });
    }
    const revised = value(reviseQuotation(ctx, quote.id)).quotation;
    expect(revised.depositTerms).toEqual(scheduleFromPreset(preset));
    value(setQuotationStatus(ctx, revised.id, "accepted"));
    const converted = value(convertQuotation(ctx, revised.id)).invoice.invoice;
    expect(converted.dueDate).toBe(converted.issueDate);
    expect(converted.total).toBe(1000);
    expect(db.select().from(schema.ledgerRecords).all()).toHaveLength(0);
  });

  it("keeps dated terms on existing quotations and refuses invalid changes to their totals or dates", () => {
    const mixed: PaymentSchedule = {
      ...schedule,
      milestones: [
        ...schedule.milestones,
        {
          label: "Materials",
          kind: "fixed",
          value: 15_000,
          due: { kind: "date", date: "2026-10-15" },
        },
      ],
      balanceDueDate: saleDate,
    };
    const quote = insertQuotation(db, 1, {
      ...draftFields,
      contactId: customer,
      depositTerms: mixed,
    });
    expect(scheduleAmounts(quote.documentTotalMinor, mixed)).toMatchObject({
      ok: true,
      advanceMinor: 75_000,
      balanceMinor: 25_000,
    });
    expect(salesPdfData("quotation", quote, branding).document.terms).toContain(
      "Materials · 15 October 2026 · 150.00 MYR",
    );

    expect(
      updateQuotation(ctx, quote.id, {
        lines: [{ ...draftFields.lines[0], unitPrice: 300 }],
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("more than the quotation total"),
    });
    expect(updateQuotation(ctx, quote.id, { currency: "USD" }).ok).toBe(false);
    expect(updateQuotation(ctx, quote.id, { issueDate: saleDate }).ok).toBe(
      false,
    );
    value(setQuotationStatus(ctx, quote.id, "accepted"));
    expect(value(convertQuotation(ctx, quote.id)).invoice.invoice.dueDate).toBe(
      saleDate,
    );
  });

  it("keeps legacy deposit amounts and handles cents across multiple percentage rows", () => {
    expect(
      scheduleAmounts(100_000, {
        kind: "percent",
        value: 3_000,
        balanceDueDate: null,
      }),
    ).toMatchObject({
      ok: true,
      advanceMinor: 30_000,
      balanceMinor: 70_000,
    });
    const paidInFull: PaymentSchedule = {
      milestones: [
        {
          label: "First",
          kind: "percent",
          value: 5_000,
          due: { kind: "acceptance" },
        },
        {
          label: "Second",
          kind: "percent",
          value: 5_000,
          due: { kind: "event" },
        },
      ],
      balanceDueDate: null,
    };
    expect(scheduleAmounts(101, paidInFull)).toMatchObject({
      ok: true,
      balanceMinor: 0,
      milestones: [{ amountMinor: 51 }, { amountMinor: 50 }],
    });
    expect(
      scheduleAmounts(101, {
        ...paidInFull,
        milestones: [
          { ...paidInFull.milestones[0], value: 5_001 },
          paidInFull.milestones[1],
        ],
      }).ok,
    ).toBe(false);
  });
});

describe("refundable same-currency advances", () => {
  it("warns above the schedule and confirms above the total using live net receipts", () => {
    const quote = insertQuotation(db, 1, {
      issueDate: depositDate,
      contactId: customer,
      currency: "MYR",
      depositTerms: { kind: "percent", value: 3_000, balanceDueDate: null },
      lines: [{ description: "Order", quantity: 1, unitPrice: 1000 }],
    });
    value(setQuotationStatus(ctx, quote.id, "accepted"));
    const deposit = receive(quote.id);
    const input = {
      kind: "receipt",
      contactId: customer,
      bankAccountId: bank,
      quoteId: quote.id,
      date: depositDate,
      amountMinor: 31_000,
      reference: "",
    } as const;
    const extra = value(
      runAdvanceAction(ctx, { ...input, requestId: "extra" }),
    );
    expect(extra).toMatchObject({
      amount: 310,
      advanceWarning: expect.stringContaining("scheduled advance"),
    });
    value(
      runAdvanceAction(ctx, {
        kind: "refund",
        advanceRecordId: deposit.id,
        bankAccountId: bank,
        amountMinor: 1_000,
        date: depositDate,
        requestId: "return-10",
      }),
    );
    expect(value(readQuoteAdvanceTotals(ctx, quote.id))).toMatchObject({
      receivedMinor: 60_000,
      scheduledMinor: 30_000,
      totalMinor: 100_000,
    });
    value(
      runAdvanceAction(ctx, {
        ...input,
        requestId: "exact-total",
        amountMinor: 40_000,
      }),
    );

    const over = { ...input, requestId: "above-total", amountMinor: 5_000 };
    expect(runAdvanceAction(ctx, over)).toMatchObject({
      ok: false,
      code: "CONFLICT",
      issues: [{ path: ["confirmQuoteOverage"] }],
    });
    expect(value(readQuoteAdvanceTotals(ctx, quote.id)).receivedMinor).toBe(
      100_000,
    );
    const received = value(
      runAdvanceAction(ctx, { ...over, confirmQuoteOverage: true }),
    );
    expect(received.amount).toBe(50);
    expect(value(runAdvanceAction(ctx, over)).id).toBe(received.id);
    expect(value(readQuoteAdvanceTotals(ctx, quote.id)).receivedMinor).toBe(
      105_000,
    );
  });

  it("requires confirmation when linking an existing advance above an unscheduled quotation total", () => {
    const deposit = receive();
    const quote = insertQuotation(db, 1, {
      issueDate: depositDate,
      contactId: customer,
      currency: "MYR",
      lines: [{ description: "Order", quantity: 1, unitPrice: 250 }],
    });
    value(setQuotationStatus(ctx, quote.id, "accepted"));
    const link = {
      kind: "link",
      recordId: deposit.id,
      quoteId: quote.id,
      reason: "Customer confirmed which order.",
    } as const;
    expect(runAdvanceAction(ctx, link)).toMatchObject({
      ok: false,
      code: "CONFLICT",
      issues: [{ path: ["confirmQuoteOverage"] }],
    });
    expect(value(readQuoteAdvanceTotals(ctx, quote.id)).receivedMinor).toBe(0);
    expect(
      value(runAdvanceAction(ctx, { ...link, confirmQuoteOverage: true })).id,
    ).toBe(deposit.id);
    expect(value(readQuoteAdvanceTotals(ctx, quote.id))).toMatchObject({
      receivedMinor: 30_000,
      scheduledMinor: null,
    });
    expect(db.select().from(schema.ledgerRecords).all()).toHaveLength(1);
  });

  it("accepts advances for separate quotations while still checking for possible duplicates", () => {
    function acceptedQuote() {
      const { quotation } = value(
        createQuotation(ctx, {
          issueDate: depositDate,
          contactId: customer,
          currency: "MYR",
          lines: [
            {
              description: "Manufacturing order",
              quantity: 1,
              unitPrice: 1000,
            },
          ],
        }),
      );
      value(setQuotationStatus(ctx, quotation.id, "accepted"));
      return quotation.id;
    }

    const firstQuote = acceptedQuote();
    const secondQuote = acceptedQuote();
    const first = receive(firstQuote);
    const input = {
      kind: "receipt",
      contactId: customer,
      bankAccountId: bank,
      quoteId: secondQuote,
      date: depositDate,
      amountMinor: 30_000,
      reference: "TRANSFER-SECOND",
      requestId: "second-quote",
    } as const;
    const second = value(runAdvanceAction(ctx, input));
    expect(second.id).not.toBe(first.id);
    expect(value(runAdvanceAction(ctx, input)).id).toBe(second.id);
    expect(
      runAdvanceAction(ctx, { ...input, requestId: "same-quote" }),
    ).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(
      runAdvanceAction(ctx, {
        ...input,
        requestId: "no-quote",
        quoteId: undefined,
      }),
    ).toMatchObject({ ok: false, code: "CONFLICT" });

    value(
      runAdvanceAction(ctx, {
        ...input,
        requestId: "unlinked",
        quoteId: undefined,
        amountMinor: 25_000,
      }),
    );
    expect(
      runAdvanceAction(ctx, {
        ...input,
        requestId: "linked",
        amountMinor: 25_000,
      }),
    ).toMatchObject({ ok: false, code: "CONFLICT" });
  });

  it("keeps cash, liability, receivable, revenue and the official receipt in step", async () => {
    const quote = insertQuotation(db, 1, {
      issueDate: depositDate,
      contactId: customer,
      currency: "MYR",
      depositTerms: {
        kind: "percent",
        value: 3_000,
        balanceDueDate: saleDate,
      },
      lines: [
        { description: "Manufacturing order", quantity: 1, unitPrice: 1000 },
      ],
    });
    value(setQuotationStatus(ctx, quote.id, "sent"));
    value(setQuotationStatus(ctx, quote.id, "accepted"));
    expect(db.select().from(schema.ledgerRecords).all()).toHaveLength(0);

    const deposit = receive(quote.id);
    expect(receive(quote.id).id).toBe(deposit.id);
    setSetting(db, SETTING_KEYS.pdfQuotationLayoutKey, "classic");
    setSetting(db, SETTING_KEYS.pdfInvoiceLayoutKey, "compact");
    setSetting(db, SETTING_KEYS.pdfHeader, "letterhead");
    setSetting(db, SETTING_KEYS.companyLetterheadPath, "company/example.png");
    const firstReceipt = value(issuePaymentReceipt(ctx, deposit.id));
    expect(
      value(issuePaymentReceipt(ctx, deposit.id, "Other")).receiptNumber,
    ).toBe(firstReceipt.receiptNumber);
    const frozen = getPaymentReceipt(db, deposit.id)!;
    expect(frozen.snapshot).toMatchObject({
      amountMinor: 30_000,
      companyName: "Example Manufacturing",
      method: "Bank transfer",
      purpose: "Advance payment",
      quoteNumber: quote.quotationNumber,
      layoutKey: "classic",
      letterheadPath: "company/example.png",
    });
    expect(isReceiptLetterheadInUse(db, "company/example.png")).toBe(true);
    expect(isReceiptLetterheadInUse(db, "company/other.png")).toBe(false);

    const control = db
      .select()
      .from(schema.accountDefaults)
      .all()
      .find(
        (row) => row.purpose === DefaultAccountPurpose.CustomerAdvances,
      )!.accountId;
    const totals = (date: string) =>
      Object.fromEntries(
        accountTotalsUpTo(db, date).map((row) => [
          row.accountId,
          row.amountMinor,
        ]),
      );
    expect(totals(depositDate)).toMatchObject({
      [bank]: 30_000,
      [control]: -30_000,
    });
    expect(balanceSheetReport(db, depositDate).owed.lines).toContainEqual(
      expect.objectContaining({ accountId: control, amountMinor: 30_000 }),
    );
    expect(profitLossReport(db, depositDate, depositDate).resultMinor).toBe(0);

    const converted = value(convertQuotation(ctx, quote.id));
    const draft = getInvoice(db, converted.invoice.invoice.id)!;
    expect(draft.dueDate).toBe(saleDate);
    expect(draft.ledgerRecordId).toBeNull();
    expect(convertQuotation(ctx, quote.id).ok).toBe(false);
    const sent = value(
      issueInvoice(ctx, draft.id, { incomeAccountId: sales }),
    ).invoice;
    const date = sent.issueDate;
    expect(totals(date)).toMatchObject({
      [bank]: 30_000,
      [control]: -30_000,
      [receivable]: 100_000,
      [sales]: -100_000,
    });

    const applied = value(
      runAdvanceAction(ctx, {
        kind: "application",
        advanceRecordId: deposit.id,
        invoiceId: sent.id,
        requestId: "apply",
        date,
        amountMinor: 30_000,
      }),
    );
    expect(
      applied.movements.map((movement) => movement.accountId),
    ).not.toContain(bank);
    expect(totals(date)).toMatchObject({
      [bank]: 30_000,
      [receivable]: 70_000,
      [sales]: -100_000,
    });
    expect(totals(date)[control] ?? 0).toBe(0);
    const partPaid = getInvoice(db, sent.id)!;
    expect(partPaid).toMatchObject({
      advanceAppliedMinor: 30_000,
      outstandingMinor: 70_000,
    });
    expect(
      salesPdfData("invoice", partPaid, {
        companyName: "Example",
        companyAddress: "",
        companyRegistrationNo: "",
      }).document,
    ).toMatchObject({ total: 1000, advanceApplied: 300, amountDue: 700 });
    expect(
      outstandingAgeing(db, { direction: "owed-to-us" }).totalOutstandingMinor,
    ).toBe(70_000);

    const closing = value(
      createRecord(ctx, {
        kind: "payment",
        direction: "we-receive",
        contactId: customer,
        date,
        currency: "MYR",
        exchangeRate: 1,
        description: "Final payment",
        amount: 700,
        paidFromAccountId: bank,
        settlements: [
          { owedMovementId: sent.owedMovementId!, amountMinor: 70_000 },
        ],
      }),
    );
    expect(
      value(issuePaymentReceipt(ctx, closing.record.id)).receiptNumber,
    ).not.toBe(firstReceipt.receiptNumber);
    expect(getPaymentReceipt(db, closing.record.id)?.snapshot.layoutKey).toBe(
      "compact",
    );
    expect(totals(date)).toMatchObject({ [bank]: 100_000, [sales]: -100_000 });
    expect(totals(date)[control] ?? 0).toBe(0);
    expect(totals(date)[receivable] ?? 0).toBe(0);
    expect(profitLossReport(db, depositDate, date).resultMinor).toBe(100_000);
    expect(getInvoice(db, sent.id)?.paid).toBe(true);
    expect(totals(depositDate)).toMatchObject({
      [bank]: 30_000,
      [control]: -30_000,
    });
    for (const record of db.select().from(schema.ledgerRecords).all())
      expect(
        getRecord(db, record.id)?.movements.reduce(
          (sum, movement) => sum + movement.amountMinor,
          0,
        ),
      ).toBe(0);
    setSetting(db, SETTING_KEYS.companyName, "Renamed Company");
    setSetting(db, SETTING_KEYS.pdfQuotationLayoutKey, "compact");
    setSetting(db, SETTING_KEYS.companyLetterheadPath, "company/other.png");
    expect(getPaymentReceipt(db, deposit.id)).toEqual(frozen);
    const pdf = await renderPaymentReceipt(
      frozen.receiptNumber,
      frozen.issueDate,
      frozen.snapshot,
      false,
    );
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const { text } = await extractText(
      await getDocumentProxy(new Uint8Array(pdf)),
      { mergePages: true },
    );
    expect(text).toContain("Payment receipt");
    expect(text).toContain("Amount received");
    expect(text).toContain("Advance payment");
    expect(text).toContain("300.00 MYR");
    expect(text).toContain("Page 1 of 1");
    expect(text).toContain("Example Manufacturing");
    expect(text).toContain("12 Jalan Contoh");
    expect(text).toContain("Reg. No: 202001000001");
    expect(text).toContain("04-1234567");
    expect(text).not.toMatch(/Bill to|Amount due|Subtotal|Renamed Company/);
    expect(issuePaymentReceipt(ctx, applied.id).ok).toBe(false);
    expect(updateRecord(ctx, deposit.id, { description: "Overwrite" }).ok).toBe(
      false,
    );
  });

  it("matches a manual payment or posts an unmatched bank line once", () => {
    const deposit = receive();
    const lineId = matchLine();
    const input = {
      contactId: customer,
      requestId: "bank-manual",
      reference: "",
      confirmNew: false,
    };
    expect(createAdvanceFromLine(ctx, lineId, input).ok).toBe(false);
    const cash = deposit.movements.find((m) => m.accountId === bank)!;
    value(setMovementMatches(ctx, cash.id, [{ lineId, amount: 300 }]));
    expect(listLineAllocations(db, lineId)[0]?.movementId).toBe(cash.id);
    expect(createAdvanceFromLine(ctx, lineId, input).ok).toBe(false);
    expect(db.select().from(schema.ledgerRecords).all()).toHaveLength(1);

    const newLineId = matchLine();
    const posted = value(
      createAdvanceFromLine(ctx, newLineId, { ...input, requestId: "new" }),
    );
    expect(
      value(
        createAdvanceFromLine(ctx, newLineId, { ...input, requestId: "new" }),
      ).id,
    ).toBe(posted.id);
    expect(
      createAdvanceFromLine(ctx, newLineId, { ...input, requestId: "another" })
        .ok,
    ).toBe(false);
    expect(customerAdvances(db, { contactId: customer })).toHaveLength(2);
  });

  it("keeps receipts tied to their original cash and refuses wrong-customer and foreign invoices", () => {
    const deposit = receive();
    const second = value(
      runAdvanceAction(ctx, {
        kind: "receipt",
        contactId: customer,
        bankAccountId: bank,
        date: depositDate,
        requestId: "deposit-two",
        amountMinor: 10_000,
        reference: "SECOND",
      }),
    );
    const other = db
      .insert(schema.contacts)
      .values({
        entityType: 2,
        legalName: "Other Customer",
      })
      .returning()
      .get()!.id;
    const makeInvoice = (
      contactId: number,
      currency: string,
      exchangeRate: number,
    ) => {
      const draft = value(
        createInvoice(ctx, {
          issueDate: saleDate,
          contactId,
          currency,
          exchangeRate,
          lines: [{ description: "Order", quantity: 1, unitPrice: 1000 }],
        }),
      ).invoice;
      return value(issueInvoice(ctx, draft.id, { incomeAccountId: sales }))
        .invoice;
    };
    const apply = {
      kind: "application" as const,
      advanceRecordId: deposit.id,
      date: saleDate,
      amountMinor: 10_000,
      requestId: "apply-multiple",
    };
    expect(
      runAdvanceAction(ctx, {
        ...apply,
        invoiceId: makeInvoice(other, "MYR", 1).id,
      }).ok,
    ).toBe(false);
    expect(
      runAdvanceAction(ctx, {
        ...apply,
        invoiceId: makeInvoice(customer, "USD", 4.7).id,
      }).ok,
    ).toBe(false);
    const sent = makeInvoice(customer, "MYR", 1);
    value(runAdvanceAction(ctx, { ...apply, invoiceId: sent.id }));
    value(
      runAdvanceAction(ctx, {
        ...apply,
        advanceRecordId: second.id,
        requestId: "apply-second",
        invoiceId: sent.id,
      }),
    );
    expect(getInvoice(db, sent.id)?.outstandingMinor).toBe(80_000);
    expect(
      customerAdvances(db, { contactId: customer }).map(
        (row) => row.unappliedMinor,
      ),
    ).toEqual([20_000, 0]);
    value(issuePaymentReceipt(ctx, deposit.id));
    expect(getPaymentReceipt(db, deposit.id)?.snapshot.invoiceNumbers).toEqual([
      sent.invoiceNumber,
    ]);
    expect(getPaymentReceipt(db, deposit.id)?.snapshot.amountMinor).toBe(
      30_000,
    );
  });

  it("guards capacity and closed dates and preserves history when unapplying and refunding", () => {
    const deposit = receive();
    const sent = invoice();
    const applyDate = "2026-10-21";
    const apply = {
      kind: "application" as const,
      advanceRecordId: deposit.id,
      invoiceId: sent.id,
      date: applyDate,
      requestId: "apply-part",
      amountMinor: 20_000,
    };
    expect(runAdvanceAction(ctx, { ...apply, amountMinor: 30_001 }).ok).toBe(
      false,
    );
    expect(
      runAdvanceAction({ db, locals: localsFor(["invoices.read"]) }, apply).ok,
    ).toBe(false);
    setSetting(db, SETTING_KEYS.accountingClosedThrough, depositDate);
    const application = value(runAdvanceAction(ctx, apply));
    expect(getInvoice(db, sent.id)?.outstandingMinor).toBe(80_000);
    expect(
      outstandingAgeing(db, {
        direction: "owed-to-us",
        dateTo: depositDate,
        asOf: depositDate,
      }).totalOutstandingMinor,
    ).toBe(0);
    expect(
      outstandingAgeing(db, {
        direction: "owed-to-us",
        dateTo: saleDate,
        asOf: saleDate,
      }).totalOutstandingMinor,
    ).toBe(100_000);
    expect(
      outstandingAgeing(db, {
        direction: "owed-to-us",
        dateTo: applyDate,
        asOf: applyDate,
      }).totalOutstandingMinor,
    ).toBe(80_000);
    for (const settlement of db.select().from(schema.settlements).all())
      expect(
        undoSettlement(
          db,
          settlement.id,
          1,
          [],
          "Keep the whole posting linked.",
        ).ok,
      ).toBe(false);
    const reverse = {
      kind: "reverse" as const,
      recordId: application.id,
      reason: "Customer changed the invoice allocation.",
    };
    setSetting(db, SETTING_KEYS.accountingClosedThrough, applyDate);
    expect(runAdvanceAction(ctx, reverse).ok).toBe(false);
    expect(getInvoice(db, sent.id)?.outstandingMinor).toBe(80_000);
    setSetting(db, SETTING_KEYS.accountingClosedThrough, depositDate);
    value(runAdvanceAction(ctx, reverse));
    expect(getInvoice(db, sent.id)?.outstandingMinor).toBe(100_000);
    value(voidInvoice(ctx, sent.id, { reissue: false }));
    expect(db.select().from(schema.settlements).all()).toHaveLength(2);
    value(
      runAdvanceAction(ctx, {
        kind: "refund",
        advanceRecordId: deposit.id,
        bankAccountId: bank,
        date: saleDate,
        requestId: "refund",
        amountMinor: 12_000,
      }),
    );
    expect(customerAdvances(db, { contactId: customer })[0]).toMatchObject({
      receivedMinor: 30_000,
      appliedMinor: 0,
      refundedMinor: 12_000,
      unappliedMinor: 18_000,
    });
  });
});
