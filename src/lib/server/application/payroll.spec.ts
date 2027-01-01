import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerDb } from "../ledger/types.js";
import { eq, sql } from "drizzle-orm";
import { getDocumentProxy, extractTextItems } from "unpdf";
import {
  AccountSubType,
  AccountType,
  EntityType,
  Role,
  StatementDirection,
  StatementExtractionState,
} from "$lib/enums.js";
import {
  payrollDraftSchema,
  type PayItemType,
  type PayrollDraft,
} from "$lib/payroll.js";
import {
  activeStatutoryItems,
  statutoryModuleFor,
  statutoryModuleOfItem,
} from "$lib/payroll/statutory.js";
import * as schema from "../db/schema.js";
import {
  releaseBook,
  resultValue as value,
} from "./__fixtures__/release-book.js";
import { localsFor } from "../permissions/test-locals.js";
import { SETTING_KEYS, setSetting } from "../settings.js";
import {
  createAccount,
  patchAccount,
  removeAccount,
  setOpeningBalance,
} from "../services/accounts.js";
import {
  createRecord,
  updateRecord,
  deleteRecord,
  voidRecord,
} from "./records.js";
import { recordVersion } from "./version.js";
import { nextNumber } from "../running-number.js";
import { runAdvanceAction } from "./customer-advances.js";
import { deleteContact, mergeContacts } from "./contacts.js";
import { createSettlements, undoSettlement } from "../services/settlements.js";
import {
  getRecord,
  integrityInputs,
  addAttachment,
} from "../queries/ledger.js";
import { payrollDocument, payrollReconciliation } from "../queries/payroll.js";
import { checkIntegrity } from "../ledger/integrity.js";
import { ledgerEvents } from "../ledger/events.js";
import { profitLossReport, cashFlowReport } from "../queries/reports.js";
import { payrollPdf, payrollPdfResponse } from "../pdf/payroll.js";
import { replaceMovementAllocations } from "../services/reconciliation.js";
import {
  readPayroll,
  readPayrollSetup,
  savePayrollDraft,
  savePayrollMapping,
  savePayrollItem,
  savePayrollSetup,
  previewPayrollDraft,
  previewPayrollApproval,
  approvePayroll,
  recordPayrollPayment,
  voidPayroll,
  reversePayrollPayment,
  payrollEvents,
} from "./payroll.js";

const MY = statutoryModuleFor("MY")!;

let book: ReturnType<typeof releaseBook>;
let worker: number;
let salary: number;
const date = "2026-11-30";
const ctx = () => ({ db: book.db, locals: localsFor([], { superuser: true }) });
const account = (name: string, type: 1 | 2 | 3 | 4 | 5, subType?: number) =>
  value(createAccount(book.db, 1, { name, type, subType: subType as never }))
    .id;
function draft(gross = "100.00"): PayrollDraft {
  return {
    workerId: worker,
    periodStart: "2026-11-01",
    periodEnd: date,
    accountingDate: date,
    gross,
    particulars: "Fixed wage fixture",
    items: [],
  };
}
function item(
  name: string,
  type: PayItemType,
  remittanceKey: string | null = null,
  requiredReview = false,
) {
  return value(
    savePayrollItem(ctx(), {
      name,
      type,
      remittanceKey,
      requiredReview,
      active: true,
      expenseAccountId: type === "deduction" ? null : book.expense,
    }),
  );
}
function addRemittance(
  input: PayrollDraft,
  kind: string,
  employee: string,
  employer: string,
) {
  input.items.push(
    {
      itemId: item(kind.toUpperCase(), "deduction", kind).id,
      assessment: "amount",
      amount: employee,
      reason: "",
    },
    {
      itemId: item(kind.toUpperCase(), "contribution", kind).id,
      assessment: "amount",
      amount: employer,
      reason: "",
    },
  );
}
function approve(input = draft()) {
  const document = value(savePayrollDraft(ctx(), { draft: input }));
  const preview = value(previewPayrollApproval(ctx(), document.id));
  const approval = {
    documentId: document.id,
    expectedVersion: document.version,
    fingerprint: preview.fingerprint,
    reviewed: true as const,
  };
  return { document: value(approvePayroll(ctx(), approval)), approval };
}
function selectMalaysia() {
  setSetting(book.db, SETTING_KEYS.companyCountry, "MY");
}
function payment(
  document: ReturnType<typeof approve>["document"],
  amount = "100.00",
  operationKey = "transfer-fixture-1",
) {
  return {
    operationKey,
    date,
    bankAccountId: book.bank,
    payeeContactId: worker,
    reference: "PRIVATE BANK REF",
    allocations: [
      {
        obligationId: document.obligations.find((o) => o.kind === "salary")!.id,
        amount,
      },
    ],
  };
}
const count = (table: typeof schema.ledgerRecords) =>
  book.db
    .select({ n: sql<number>`count(*)` })
    .from(table)
    .get()!.n;
beforeEach(() => {
  book = releaseBook();
  setSetting(book.db, SETTING_KEYS.companyName, "Fixture Employer");
  setSetting(book.db, SETTING_KEYS.companyCountry, "");
  worker = book.db
    .insert(schema.contacts)
    .values({
      legalName: "Private Worker",
      entityType: EntityType.Individual,
      address: "Frozen worker address",
    })
    .returning()
    .get().id;
  book.db
    .insert(schema.contactRoles)
    .values({ contactId: worker, role: Role.Employee })
    .run();
  salary = account(
    "Salaries payable",
    AccountType.Liability,
    AccountSubType.AccruedLiabilities,
  );
  value(
    savePayrollMapping(ctx(), {
      kind: "salary",
      label: "Wages",
      expenseAccountId: book.expense,
      liabilityAccountId: salary,
      payeeContactId: null,
    }),
  );
});
afterEach(() => {
  book.raw.close();
});

describe("Payroll Lite", () => {
  it("uses Malaysia schedule cutoffs, contribution caps and the monthly PCB threshold", () => {
    const zero = { gross: 0, epf: 0, pcb: 0 };
    expect(MY.calculate("2026-01", 500000, zero)).toMatchObject({
      "my-epf-employee": 55000,
      "my-epf-employer": 65000,
    });
    expect(MY.calculate("2026-01", 500001, zero)).toMatchObject({
      "my-epf-employee": 56100,
      "my-epf-employer": 61200,
    });
    expect(MY.calculate("2026-06", 2000001, zero)).toMatchObject({
      "my-epf-employee": 220100,
      "my-epf-employer": 240100,
      "my-socso-employee": 2975,
      "my-socso-employer": 10415,
      "my-eis-employee": 1190,
      "my-eis-employer": 1190,
    });
    expect(MY.calculate("2026-01", 260000, zero)["my-pcb"]).toBe(0);
    expect(MY.calculate("2026-01", 550000, zero)["my-pcb"]).toBe(15250);
    const december = { gross: 6050000, epf: 665500, pcb: 182001 };
    expect(MY.calculate("2026-12", 550000, december)["my-pcb"]).toBe(0);
    expect(
      MY.calculate("2026-12", 550000, { ...december, pcb: 181999 })["my-pcb"],
    ).toBe(1005);
    expect(() => MY.calculate("2028-01", 550000, zero)).toThrow(
      "2026 and 2027 pay months",
    );
  });

  it("uses the 2027 HASiL personal relief and revised PCB bands", () => {
    const zero = { gross: 0, epf: 0, pcb: 0 };
    expect(MY.calculate("2027-01", 550000, zero)).toMatchObject({
      "my-epf-employee": 60500,
      "my-epf-employer": 66000,
      "my-eis-employee": 1090,
      "my-eis-employer": 1090,
      "my-pcb": 12500,
    });
    const december2026 = MY.calculate("2026-12", 550000, zero);
    const january2027 = MY.calculate("2027-01", 550000, zero);
    expect(january2027["my-socso-employee"]).toBe(
      december2026["my-socso-employee"],
    );
    expect(january2027["my-socso-employer"]).toBe(
      december2026["my-socso-employer"],
    );
    expect(MY.calculate("2027-01", 800000, zero)["my-pcb"]).toBe(45835);
    expect(MY.calculate("2027-01", 1200000, zero)["my-pcb"]).toBe(131835);
    expect(MY.calculate("2027-01", 9000000, zero)["my-pcb"]).toBe(2223335);
  });

  it("picks statutory rules by business country and by item id", () => {
    expect(MY.country).toBe("MY");
    expect(statutoryModuleFor("SG")).toBeNull();
    expect(statutoryModuleFor(null)).toBeNull();
    expect(statutoryModuleOfItem("my-pcb")).toBe(MY);
    expect(statutoryModuleOfItem("bonus")).toBeNull();
    const all = MY.payItems.map(({ id }) => ({ id, active: true }));
    expect(activeStatutoryItems(MY, all).size).toBe(7);
    const enabled = activeStatutoryItems(
      MY,
      all.map((item) => ({ ...item, active: item.id !== "my-pcb" })),
    );
    expect(enabled.size).toBe(6);
    expect(enabled.has("my-pcb")).toBe(false);
    expect(MY.rulesForMonth("2026-03")?.version).toBe(
      "MY-2026-standard-monthly",
    );
    expect(MY.rulesForMonth("2027-01")?.version).toBe(
      "MY-2027-standard-monthly",
    );
    expect(MY.rulesForMonth("2027-13")).toBeNull();
    expect(MY.rulesForMonth("2028-01")).toBeNull();
  });

  it("reads a draft saved before the statutory rename", () => {
    const legacy = payrollDraftSchema.parse({
      ...draft(),
      malaysia: {
        confirmed: true,
        opening: { gross: "100.00", epf: "11.00", pcb: "0" },
      },
    });
    expect(legacy).not.toHaveProperty("malaysia");
    expect(legacy.statutory).toEqual({
      opening: { gross: "100.00", epf: "11.00", pcb: "0" },
    });
    expect(
      payrollDraftSchema.parse({
        ...draft(),
        malaysia: { confirmed: false },
        statutory: { confirmed: true },
      }).statutory,
    ).toEqual({});
  });

  it("refuses automatic statutory payroll when the business country has no rules", () => {
    selectMalaysia();
    const january: PayrollDraft = {
      ...draft("5500.00"),
      periodStart: "2026-01-01",
      periodEnd: "2026-01-31",
      accountingDate: "2026-01-31",
      statutory: {},
    };
    setSetting(book.db, SETTING_KEYS.companyCountry, "SG");
    const saved = value(savePayrollDraft(ctx(), { draft: january }));
    expect(previewPayrollApproval(ctx(), saved.id)).toMatchObject({
      ok: false,
      code: "REFUSED",
      reason: expect.stringContaining("business country"),
    });
    setSetting(book.db, SETTING_KEYS.companyCountry, "");
    expect(previewPayrollApproval(ctx(), saved.id)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("business country"),
    });
  });

  it("approves computed statutory items and carries PCB forward from wages paid in the prior month", () => {
    selectMalaysia();
    const agency = book.db
      .insert(schema.contacts)
      .values({ legalName: "Statutory recipient", entityType: 2 })
      .returning()
      .get().id;
    for (const group of ["epf", "socso", "eis", "pcb"]) {
      value(
        savePayrollMapping(ctx(), {
          kind: group,
          label: group.toUpperCase(),
          expenseAccountId: null,
          liabilityAccountId: account(
            group + " payable",
            AccountType.Liability,
            AccountSubType.TaxPayable,
          ),
          payeeContactId: agency,
        }),
      );
    }
    const configured = value(readPayrollSetup(ctx())).items;
    for (const item of MY.payItems) {
      const existing = configured.find((row) => row.id === item.id)!;
      value(
        savePayrollItem(ctx(), {
          ...existing,
          remittanceKey: item.id.split("-")[1],
          expenseAccountId: item.type === "contribution" ? book.expense : null,
        }),
      );
    }
    const january: PayrollDraft = {
      ...draft("5500.00"),
      periodStart: "2026-01-01",
      periodEnd: "2026-01-31",
      accountingDate: "2026-01-31",
      statutory: {},
    };
    const { document } = approve(january);
    expect(document.snapshot?.statutory).toMatchObject({
      rules: "MY-2026-standard-monthly",
      month: "2026-01",
      fromMonth: "2026-01",
      yearToDate: { gross: 550000, epf: 60500, pcb: 15250 },
    });
    expect(
      document.obligations.find((obligation) => obligation.kind === "epf")
        ?.amountMinor,
    ).toBe(126500);
    expect(document.snapshot?.netMinor).toBe(470435);
    expect(document.snapshot?.employerCostMinor).toBe(626625);
    expect(checkIntegrity(integrityInputs(book.db)).ok).toBe(true);
    const newYearDraft = {
      ...january,
      periodStart: "2027-01-01",
      periodEnd: "2027-01-31",
      accountingDate: "2027-01-31",
    };
    const live = value(previewPayrollDraft(ctx(), newYearDraft));
    const changed = value(
      previewPayrollDraft(ctx(), { ...newYearDraft, gross: "8000.00" }),
    );
    expect(
      live.components.find((item) => item.itemId === "my-pcb")?.amountMinor,
    ).toBe(12500);
    expect(
      changed.components.find((item) => item.itemId === "my-pcb")?.amountMinor,
    ).toBe(45835);
    expect(changed.employerCostMinor).toBeGreaterThan(live.employerCostMinor);
    expect(live).not.toHaveProperty("fingerprint");
    const newYear = value(savePayrollDraft(ctx(), { draft: newYearDraft }));
    const newYearReview = value(previewPayrollApproval(ctx(), newYear.id));
    expect(newYearReview.snapshot).toMatchObject(live);
    const newYearApproval = {
      documentId: newYear.id,
      expectedVersion: newYearReview.version,
      fingerprint: newYearReview.fingerprint,
    };
    expect(
      approvePayroll(ctx(), { ...newYearApproval, reviewed: false }).ok,
    ).toBe(false);
    const newYearDocument = value(
      approvePayroll(ctx(), { ...newYearApproval, reviewed: true }),
    );
    expect(newYearDocument.snapshot?.statutory).toMatchObject({
      rules: "MY-2027-standard-monthly",
      month: "2027-01",
      fromMonth: "2027-01",
      yearToDate: { gross: 550000, epf: 60500, pcb: 12500 },
    });
    const february = value(
      savePayrollDraft(ctx(), {
        draft: {
          ...january,
          periodStart: "2026-02-01",
          periodEnd: "2026-02-28",
          accountingDate: "2026-02-28",
        },
      }),
    );
    expect(previewPayrollApproval(ctx(), february.id)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("fully paid"),
    });
    value(
      recordPayrollPayment(ctx(), {
        ...payment(document, "4704.35"),
        date: "2026-01-31",
      }),
    );
    expect(
      value(previewPayrollApproval(ctx(), february.id)).snapshot.statutory
        ?.yearToDate,
    ).toEqual({
      gross: 1100000,
      epf: 121000,
      pcb: 30500,
    });
    const employeeEpf = value(readPayrollSetup(ctx())).items.find(
      (item) => item.id === "my-epf-employee",
    )!;
    value(savePayrollItem(ctx(), { ...employeeEpf, active: false }));
    const partial = value(previewPayrollApproval(ctx(), february.id)).snapshot;
    expect(
      partial.components.some((item) => item.itemId === employeeEpf.id),
    ).toBe(false);
    expect(
      partial.components.find((item) => item.itemId === "my-epf-employer")
        ?.amountMinor,
    ).toBe(66000);
    expect(partial.statutory?.yearToDate.epf).toBe(60500);
    expect(
      partial.components.find((item) => item.itemId === "my-pcb")?.amountMinor,
    ).toBeGreaterThan(15250);
    const pcb = value(readPayrollSetup(ctx())).items.find(
      (item) => item.id === "my-pcb",
    )!;
    value(savePayrollItem(ctx(), { ...pcb, active: false }));
    const later = value(
      savePayrollDraft(ctx(), {
        draft: {
          ...january,
          periodStart: "2026-06-01",
          periodEnd: "2026-06-30",
          accountingDate: "2026-06-30",
        },
      }),
    );
    const noTax = value(previewPayrollApproval(ctx(), later.id)).snapshot;
    expect(noTax.components.some((item) => item.itemId === pcb.id)).toBe(false);
    expect(noTax.statutory?.openingComplete).toBe(false);
    const duplicate = value(savePayrollDraft(ctx(), { draft: january }));
    expect(previewPayrollApproval(ctx(), duplicate.id)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("once per employee"),
    });
  });

  it("keeps payslip and payment-receipt counters independent", () => {
    setSetting(book.db, SETTING_KEYS.sequenceTemplate, "{YYYY}-{SEQ:3}");
    expect(nextNumber(book.db, "receipt", date)).toBe("2026-001");
    expect(approve().document.reference).toBe("PAYROLL/2026-001");
    expect(nextNumber(book.db, "receipt", date)).toBe("2026-002");
    const counters = book.db.select().from(schema.appSequences).all();
    expect(
      counters.find(
        (c) => c.documentType === schema.SEQUENCE_DOCUMENT_TYPE.payroll,
      )?.lastSequence,
    ).toBe(1);
    expect(
      counters.find(
        (c) => c.documentType === schema.SEQUENCE_DOCUMENT_TYPE.receipt,
      )?.lastSequence,
    ).toBe(2);
  });

  it("keeps customer advances and payroll liabilities separate in the same book", () => {
    book.db
      .insert(schema.contactRoles)
      .values({ contactId: worker, role: Role.Customer })
      .run();
    const advance = value(
      runAdvanceAction(ctx(), {
        kind: "receipt",
        requestId: "customer-payroll-coexistence",
        date,
        contactId: worker,
        bankAccountId: book.bank,
        amountMinor: 30000,
        reference: "Customer deposit",
        method: "Bank transfer",
      }),
    );
    const advanceControl = advance.movements.find(
      (m) => m.accountId !== book.bank,
    )!.accountId;
    expect(advanceControl).not.toBe(salary);
    expect(
      savePayrollMapping(ctx(), {
        kind: "salary",
        label: "Wages",
        expenseAccountId: book.expense,
        liabilityAccountId: advanceControl,
        payeeContactId: null,
      }).ok,
    ).toBe(false);
    const { document } = approve();
    value(recordPayrollPayment(ctx(), payment(document)));
    expect(payrollReconciliation(book.db)).toMatchObject([
      { glMinor: 0, outstandingMinor: 0, differenceMinor: 0 },
    ]);
    expect(
      updateRecord(ctx(), advance.id, {
        description: "Bypass advance ownership",
      }).ok,
    ).toBe(false);
    expect(checkIntegrity(integrityInputs(book.db)).ok).toBe(true);
  });
  it("serves authorized PDFs privately and denies unauthorized direct downloads before lookup", async () => {
    const { document } = approve();
    const response = await payrollPdfResponse(ctx(), document.id);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(100);
    const denied = await payrollPdfResponse(
      { ...ctx(), locals: localsFor(["records.read"]) },
      document.id,
    );
    const missingDenied = await payrollPdfResponse(
      { ...ctx(), locals: localsFor([]) },
      999999,
    );
    expect(denied.status).toBe(403);
    expect(missingDenied.status).toBe(403);
    expect(await denied.text()).toBe(await missingDenied.text());
    expect(denied.headers.get("cache-control")).toContain("no-store");
  }, 20_000);

  it("allows scoped payroll operators without giving them general journal permissions", () => {
    const scoped = {
      ...ctx(),
      locals: localsFor([
        "payroll.read",
        "payroll.draft",
        "payroll.approve",
        "payroll.pay",
      ]),
    };
    const document = value(savePayrollDraft(scoped, { draft: draft() }));
    const preview = value(previewPayrollApproval(scoped, document.id));
    const approved = value(
      approvePayroll(scoped, {
        documentId: document.id,
        expectedVersion: document.version,
        fingerprint: preview.fingerprint,
        reviewed: true,
      }),
    );
    value(recordPayrollPayment(scoped, payment(approved)));
    expect(
      createRecord(scoped, {
        kind: "journal",
        date,
        description: "General adjustment",
        amount: 1,
        currency: "MYR",
        exchangeRate: 1,
        movements: [
          { accountId: book.expense, amountMinor: 100 },
          { accountId: book.bank, amountMinor: -100 },
        ],
      }),
    ).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });

  it("requires a reporting cut-off decision for cross-month pay periods", () => {
    const input = { ...draft(), periodStart: "2026-10-31" };
    const document = value(savePayrollDraft(ctx(), { draft: input }));
    expect(previewPayrollApproval(ctx(), document.id)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("cut-off"),
    });
    const reviewed = value(
      savePayrollDraft(ctx(), {
        documentId: document.id,
        expectedVersion: document.version,
        draft: { ...input, cutoffReviewed: true },
      }),
    );
    expect(previewPayrollApproval(ctx(), reviewed.id).ok).toBe(true);
  });

  it("rejects missing contribution amounts instead of treating omissions as explicit zeros", () => {
    const input: unknown = {
      ...draft(),
      items: [{ itemId: "missing-amount", reason: "Missing inputs" }],
    };
    expect(savePayrollDraft(ctx(), { draft: input })).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
  });
  it("serializes competing payments across independent processes and SQLite connections", async () => {
    const { document } = approve();
    const root = mkdtempSync(join(tmpdir(), "akaun-payroll-race-"));
    const path = join(root, "fixture.db");
    writeFileSync(path, book.raw.serialize());
    try {
      const children = ["concurrent-payment-one", "concurrent-payment-two"].map(
        (key) =>
          Bun.spawn(
            [
              process.execPath,
              "--preload",
              "./scripts/mcp-test-preload.ts",
              "./src/lib/server/application/__fixtures__/payroll-payment-worker.ts",
              path,
              JSON.stringify(payment(document, "100.00", key)),
            ],
            {
              cwd: process.cwd(),
              stdin: "pipe",
              stdout: "pipe",
              stderr: "pipe",
            },
          ),
      );
      for (const child of children) {
        child.stdin.write("start");
        child.stdin.end();
      }
      const results = await Promise.all(
        children.map(async (child) => {
          const [output, errors, status] = await Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
            child.exited,
          ]);
          if (status !== 0) throw new Error(errors);
          return JSON.parse(output) as { ok: boolean };
        }),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const raw = new Database(path);
      try {
        const db = drizzle(raw, { schema }) as LedgerDb;
        expect(payrollDocument(db, document.id)!.outstandingMinor).toBe(0);
        expect(
          db.select().from(schema.payrollPaymentRecords).all(),
        ).toHaveLength(1);
        expect(payrollReconciliation(db)[0].differenceMinor).toBe(0);
      } finally {
        raw.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("rolls back an interrupted payment after allocations without losing capacity or notifying clients", () => {
    const { document } = approve();
    book.raw.exec(
      "CREATE TRIGGER payroll_payment_fail BEFORE INSERT ON payroll_history WHEN NEW.action = 'payment' BEGIN SELECT RAISE(ABORT, 'fixture payment failure'); END",
    );
    const emitted: unknown[] = [];
    const capture = (payload: unknown) => emitted.push(payload);
    ledgerEvents.on("record-update", capture);
    try {
      expect(() => recordPayrollPayment(ctx(), payment(document))).toThrow(
        "fixture payment failure",
      );
    } finally {
      ledgerEvents.off("record-update", capture);
    }
    expect(
      book.db.select().from(schema.payrollPaymentRecords).all(),
    ).toHaveLength(0);
    expect(book.db.select().from(schema.settlements).all()).toHaveLength(0);
    expect(count(schema.ledgerRecords)).toBe(1);
    expect(emitted).toHaveLength(0);
    book.raw.exec("DROP TRIGGER payroll_payment_fail");
    value(recordPayrollPayment(ctx(), payment(document)));
    expect(payrollDocument(book.db, document.id)!.state).toBe("Paid");
  });

  it("refuses unsafe amounts and never posts a negative or zero-net payroll", () => {
    for (const gross of [
      "0.00",
      "-1.00",
      "1.001",
      "1e3",
      "90071992547409.92",
    ]) {
      const document = value(savePayrollDraft(ctx(), { draft: draft(gross) }));
      expect(previewPayrollApproval(ctx(), document.id).ok).toBe(false);
    }
    value(
      savePayrollMapping(ctx(), {
        kind: "withholding",
        label: "Withholding",
        expenseAccountId: null,
        liabilityAccountId: account(
          "Withholding payable",
          AccountType.Liability,
          AccountSubType.TaxPayable,
        ),
        payeeContactId: worker,
      }),
    );
    for (const amount of ["100.00", "100.01"]) {
      const input = draft();
      input.items = [
        {
          itemId: item("Custom deduction", "deduction", "withholding").id,
          assessment: "amount",
          amount,
          reason: "",
        },
      ];
      const document = value(savePayrollDraft(ctx(), { draft: input }));
      expect(previewPayrollApproval(ctx(), document.id).ok).toBe(false);
    }
    expect(count(schema.ledgerRecords)).toBe(0);
  });
  it("adds an earning to gross and net pay and requires a new preview after editing the item", () => {
    const bonus = item("Performance bonus", "earning");
    const input = draft();
    input.items.push({
      itemId: bonus.id,
      amount: "25.00",
      assessment: "amount",
      reason: "",
    });
    const saved = value(savePayrollDraft(ctx(), { draft: input }));
    const first = value(previewPayrollApproval(ctx(), saved.id));
    expect(first.snapshot).toMatchObject({
      grossMinor: 12500,
      netMinor: 12500,
      employerCostMinor: 12500,
    });
    value(savePayrollItem(ctx(), { ...bonus, name: "Quarterly bonus" }));
    const request = {
      documentId: saved.id,
      expectedVersion: saved.version,
      fingerprint: first.fingerprint,
      reviewed: true,
    };
    expect(approvePayroll(ctx(), request)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("settings changed"),
    });
    const current = value(previewPayrollApproval(ctx(), saved.id));
    const issued = value(
      approvePayroll(ctx(), { ...request, fingerprint: current.fingerprint }),
    );
    value(
      savePayrollItem(ctx(), { ...bonus, name: "New name", active: false }),
    );
    expect(
      payrollDocument(book.db, issued.id)?.snapshot?.components,
    ).toMatchObject([{ name: "Quarterly bonus", amountMinor: 2500 }]);
    expect(
      getRecord(book.db, issued.accrualRecordId!)!.movements.map(
        (m) => m.amountMinor,
      ),
    ).toEqual([12500, -12500]);
  });

  it("shows country system items automatically and keeps custom items and local overrides when switching countries", () => {
    const custom = item("Custom bonus", "earning");
    const getItems = () => value(readPayrollSetup(ctx())).items;
    expect(getItems()).toEqual([custom]);
    selectMalaysia();
    const system = getItems().filter((item) => item.id !== custom.id);
    expect(system.map((item) => item.id)).toEqual(
      MY.payItems.map((item) => item.id),
    );
    expect(system.every((item) => item.active && item.requiredReview)).toBe(
      true,
    );
    expect(book.db.select().from(schema.payrollItems).all()).toEqual([custom]);
    const pcb = system.find((item) => item.id === "my-pcb")!;
    expect(
      savePayrollItem(ctx(), { ...pcb, name: "Renamed PCB" }),
    ).toMatchObject({ ok: false });
    value(savePayrollItem(ctx(), { ...pcb, active: false }));
    expect(getItems().find((item) => item.id === pcb.id)?.active).toBe(false);
    setSetting(book.db, SETTING_KEYS.companyCountry, "SG");
    expect(value(readPayrollSetup(ctx())).statutory).toBeNull();
    expect(getItems()).toEqual([custom]);
    expect(savePayrollItem(ctx(), pcb)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("business country"),
    });
    selectMalaysia();
    expect(getItems().find((item) => item.id === pcb.id)?.active).toBe(false);
    expect(getItems().find((item) => item.id === custom.id)).toEqual(custom);
  });
  it("approves RM100 once, leaves it unpaid, records payment once and ties to the control account", () => {
    const { document, approval } = approve();
    expect(document.snapshot).toMatchObject({
      grossMinor: 10000,
      netMinor: 10000,
      employerCostMinor: 10000,
    });
    expect(document.state).toBe("Unpaid");
    const accrual = getRecord(book.db, document.accrualRecordId!)!;
    expect(accrual.movements.map((m) => m.amountMinor)).toEqual([
      10000, -10000,
    ]);
    expect(accrual.paid).toBe(false);
    expect(value(approvePayroll(ctx(), approval)).id).toBe(document.id);
    expect(count(schema.ledgerRecords)).toBe(1);
    const input = payment(document);
    const paid = value(recordPayrollPayment(ctx(), input));
    expect(value(recordPayrollPayment(ctx(), input))).toEqual(paid);
    expect(count(schema.ledgerRecords)).toBe(2);
    expect(payrollDocument(book.db, document.id)!.state).toBe("Paid");
    expect(
      getRecord(book.db, paid.recordId)!.movements.map((m) => m.amountMinor),
    ).toEqual([10000, -10000]);
    expect(payrollReconciliation(book.db)).toMatchObject([
      {
        glMinor: 0,
        outstandingMinor: 0,
        differenceMinor: 0,
        unownedMovements: 0,
      },
    ]);
    expect(checkIntegrity(integrityInputs(book.db)).ok).toBe(true);
  });

  it("recognizes wages on approval while only actual transfers change cash", () => {
    const { document } = approve();
    expect(profitLossReport(book.db, "2026-11-01", date).resultMinor).toBe(
      -10000,
    );
    expect(
      cashFlowReport(book.db, "2026-11-01", date).operating.totalMinor,
    ).toBe(0);
    value(recordPayrollPayment(ctx(), payment(document)));
    expect(profitLossReport(book.db, "2026-11-01", date).resultMinor).toBe(
      -10000,
    );
    expect(
      cashFlowReport(book.db, "2026-11-01", date).operating.totalMinor,
    ).toBe(-10000);
  });

  it("does not silently omit a required configured pay item", () => {
    item("Required pension assessment", "deduction", null, true);
    const input = draft();
    const document = value(savePayrollDraft(ctx(), { draft: input }));
    expect(previewPayrollApproval(ctx(), document.id)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("Required pension assessment"),
    });
    expect(count(schema.ledgerRecords)).toBe(0);
  });
  it("requires a reason for non-applicability and applicable zero amounts", () => {
    const deduction = item("Assessed deduction", "deduction");
    for (const assessment of ["not_applicable", "amount"] as const) {
      const input = draft();
      input.items = [
        { itemId: deduction.id, assessment, amount: "0.00", reason: "" },
      ];
      const document = value(savePayrollDraft(ctx(), { draft: input }));
      expect(previewPayrollApproval(ctx(), document.id).ok).toBe(false);
    }
  });
  it("seals snapshots and rejects stale previews after employer or mapping changes", () => {
    const document = value(savePayrollDraft(ctx(), { draft: draft() }));
    const preview = value(previewPayrollApproval(ctx(), document.id));
    setSetting(book.db, SETTING_KEYS.companyName, "Changed employer");
    expect(
      approvePayroll(ctx(), {
        documentId: document.id,
        expectedVersion: document.version,
        fingerprint: preview.fingerprint,
        reviewed: true,
      }),
    ).toMatchObject({ ok: false });
    const approved = approve().document;
    book.db
      .update(schema.contacts)
      .set({ legalName: "Renamed worker", address: "Changed address" })
      .where(eq(schema.contacts.id, worker))
      .run();
    setSetting(book.db, SETTING_KEYS.companyName, "Again changed");
    expect(payrollDocument(book.db, approved.id)!.snapshot).toMatchObject({
      worker: { name: "Private Worker", address: "Frozen worker address" },
      employer: { name: "Changed employer" },
    });
    expect(
      savePayrollDraft(ctx(), {
        documentId: approved.id,
        expectedVersion: approved.version,
        draft: draft("200.00"),
      }),
    ).toMatchObject({ ok: false });
  });
  it("keeps partial payment history and refuses changed retries and over-allocation", () => {
    const { document } = approve();
    const input = payment(document, "40.00");
    value(recordPayrollPayment(ctx(), input));
    expect(payrollDocument(book.db, document.id)).toMatchObject({
      state: "Part paid",
      outstandingMinor: 6000,
    });
    expect(
      recordPayrollPayment(ctx(), {
        ...input,
        allocations: [{ ...input.allocations[0], amount: "41.00" }],
      }),
    ).toMatchObject({ ok: false });
    expect(
      recordPayrollPayment(
        ctx(),
        payment(document, "60.01", "transfer-overflow"),
      ),
    ).toMatchObject({ ok: false });
    value(
      recordPayrollPayment(
        ctx(),
        payment(document, "60.00", "transfer-complete"),
      ),
    );
    expect(payrollDocument(book.db, document.id)!.state).toBe("Paid");
    expect(
      recordPayrollPayment(
        ctx(),
        payment(document, "0.01", "transfer-too-much"),
      ),
    ).toMatchObject({ ok: false });
  });
  it("refuses wrong payees, duplicate obligations, wrong bank types and transfers before accrual", () => {
    const { document } = approve();
    const input = payment(document);
    for (const changed of [
      { payeeContactId: worker + 1 },
      { allocations: [input.allocations[0], input.allocations[0]] },
      { bankAccountId: salary },
      { date: "2026-11-25" },
    ])
      expect(
        recordPayrollPayment(ctx(), { ...input, ...changed }),
      ).toMatchObject({ ok: false });
    expect(count(schema.ledgerRecords)).toBe(1);
  });
  it("warns about a likely duplicate actual transfer even with a distinct key", () => {
    const first = approve().document,
      second = approve().document;
    value(recordPayrollPayment(ctx(), payment(first)));
    expect(
      recordPayrollPayment(
        ctx(),
        payment(second, "100.00", "another-transfer"),
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("already recorded"),
    });
    value(
      recordPayrollPayment(ctx(), {
        ...payment(second, "100.00", "another-transfer"),
        confirmDuplicate: true,
      }),
    );
  });
  it("retains original liability accounts after changing defaults", () => {
    const { document } = approve();
    const replacement = account(
      "New salaries payable",
      AccountType.Liability,
      AccountSubType.AccruedLiabilities,
    );
    value(
      savePayrollMapping(ctx(), {
        kind: "salary",
        label: "Wages",
        expenseAccountId: book.expense,
        liabilityAccountId: replacement,
        payeeContactId: null,
      }),
    );
    const result = value(recordPayrollPayment(ctx(), payment(document)));
    expect(getRecord(book.db, result.recordId)!.movements[0].accountId).toBe(
      salary,
    );
    expect(
      payrollReconciliation(book.db).every((r) => r.differenceMinor === 0),
    ).toBe(true);
  });
  it("protects generated records, allocations, attachments and reserved account creation from generic writes", () => {
    const { document } = approve();
    const recordId = document.accrualRecordId!;
    expect(
      updateRecord(ctx(), recordId, { description: "Changed" }),
    ).toMatchObject({ ok: false });
    expect(deleteRecord(ctx(), recordId)).toMatchObject({ ok: false });
    expect(
      voidRecord(ctx(), recordId, {
        reason: "Generic void attempt",
        expectedVersion: recordVersion(book.db, recordId),
      }),
    ).toMatchObject({ ok: false });
    expect(() =>
      addAttachment(book.db, recordId, "secret.pdf", "secret.pdf"),
    ).toThrow("Payroll");
    const manual = createRecord(ctx(), {
      kind: "journal",
      date,
      amount: 100,
      currency: "MYR",
      exchangeRate: 1,
      description: "Manual clearing",
      movements: [
        { accountId: salary, amountMinor: 10000 },
        { accountId: book.bank, amountMinor: -10000 },
      ],
    });
    expect(manual).toMatchObject({
      ok: false,
      reason: expect.stringContaining("reserved"),
    });
    const paid = value(recordPayrollPayment(ctx(), payment(document)));
    const paymentSide = getRecord(book.db, paid.recordId)!.movements[0].id;
    expect(
      createSettlements(book.db, 1, paymentSide, [
        { owedMovementId: document.obligations[0].movementId, amountMinor: 1 },
      ]).ok,
    ).toBe(false);
    const allocation = book.db.select().from(schema.settlements).get()!;
    expect(() =>
      undoSettlement(
        book.db,
        allocation.id,
        1,
        undefined,
        "Generic undo attempt",
      ),
    ).toThrow("Payroll");
    expect(payrollDocument(book.db, document.id)!.state).toBe("Paid");
  });
  it("allows an isolated expense-tax review without changing wage facts", () => {
    const { document } = approve();
    const result = updateRecord(ctx(), document.accrualRecordId!, {
      taxOverrides: [
        {
          accountId: book.expense,
          occurrence: 0,
          treatment: "ordinary_deductible",
          percentageBps: 10000,
          reason: "Verified payroll expense tax classification",
        },
      ],
    });
    expect(result.ok).toBe(true);
    expect(payrollDocument(book.db, document.id)!.snapshot).toEqual(
      document.snapshot,
    );
    expect(
      getRecord(book.db, document.accrualRecordId!)!.movements.map(
        (m) => m.amountMinor,
      ),
    ).toEqual([10000, -10000]);
  });
  it("protects referenced contacts and mapped account lifecycle", () => {
    const { document } = approve();
    expect(deleteContact(ctx(), worker)).toMatchObject({ ok: false });
    const other = book.db
      .insert(schema.contacts)
      .values({ legalName: "Another worker", entityType: 1 })
      .returning()
      .get().id;
    expect(
      mergeContacts(ctx(), { survivorId: other, loserIds: [worker] }),
    ).toMatchObject({ ok: false });
    expect(patchAccount(book.db, salary, 1, { active: false }).ok).toBe(false);
    expect(removeAccount(book.db, salary, 1).ok).toBe(false);
    book.db
      .delete(schema.contactRoles)
      .where(eq(schema.contactRoles.contactId, worker))
      .run();
    value(recordPayrollPayment(ctx(), payment(document)));
    const next = value(savePayrollDraft(ctx(), { draft: draft() }));
    expect(previewPayrollApproval(ctx(), next.id).ok).toBe(false);
  });
  it("refuses legacy control balances instead of silently adopting them", () => {
    const control = account(
      "Legacy payroll liability",
      AccountType.Liability,
      AccountSubType.AccruedLiabilities,
    );
    value(setOpeningBalance(book.db, control, 1, { amountMinor: 10000, date }));
    expect(
      savePayrollMapping(ctx(), {
        kind: "salary",
        label: "Wages",
        expenseAccountId: book.expense,
        liabilityAccountId: control,
        payeeContactId: null,
      }),
    ).toMatchObject({ ok: false });
  });
  it("voids wholly unpaid open payroll and links a new replacement", () => {
    const { document } = approve();
    const voided = value(
      voidPayroll(ctx(), {
        documentId: document.id,
        expectedVersion: document.version,
        reason: "Incorrect wages in draft approval",
      }),
    );
    expect(voided.state).toBe("Voided");
    expect(payrollReconciliation(book.db)[0]).toMatchObject({
      glMinor: 0,
      outstandingMinor: 0,
    });
    const replacement = value(
      savePayrollDraft(ctx(), {
        draft: draft("120.00"),
        replacesId: document.id,
      }),
    );
    const preview = value(previewPayrollApproval(ctx(), replacement.id));
    const approved = value(
      approvePayroll(ctx(), {
        documentId: replacement.id,
        expectedVersion: replacement.version,
        fingerprint: preview.fingerprint,
        reviewed: true,
      }),
    );
    expect(approved.reference).not.toBe(document.reference);
    expect(approved.replacesId).toBe(document.id);
    expect(checkIntegrity(integrityInputs(book.db)).ok).toBe(true);
  });
  it("reverses erroneous open payment recordings atomically and retains retry identity", () => {
    const { document } = approve();
    const input = payment(document);
    const paid = value(recordPayrollPayment(ctx(), input));
    expect(
      voidPayroll(ctx(), {
        documentId: document.id,
        expectedVersion: document.version,
        reason: "Cannot void paid payroll",
      }).ok,
    ).toBe(false);
    value(
      reversePayrollPayment(ctx(), {
        recordId: paid.recordId,
        reason: "The transfer was recorded accidentally",
      }),
    );
    expect(payrollDocument(book.db, document.id)).toMatchObject({
      state: "Unpaid",
      outstandingMinor: 10000,
    });
    expect(
      payrollDocument(book.db, document.id)!.payments[0].reversedAt,
    ).not.toBeNull();
    expect(value(recordPayrollPayment(ctx(), input)).recordId).toBe(
      paid.recordId,
    );
    expect(count(schema.ledgerRecords)).toBe(3);
    expect(payrollReconciliation(book.db)[0].differenceMinor).toBe(0);
  });
  it("permits open payments against closed accruals but refuses closed corrections", () => {
    const { document } = approve();
    setSetting(book.db, SETTING_KEYS.accountingClosedThrough, date);
    expect(
      voidPayroll(ctx(), {
        documentId: document.id,
        expectedVersion: document.version,
        reason: "Closed accrual correction",
      }).ok,
    ).toBe(false);
    const input = { ...payment(document), date: "2026-12-01" };
    const paid = value(recordPayrollPayment(ctx(), input));
    setSetting(book.db, SETTING_KEYS.accountingClosedThrough, "2026-12-31");
    expect(
      reversePayrollPayment(ctx(), {
        recordId: paid.recordId,
        reason: "Closed payment correction",
      }).ok,
    ).toBe(false);
    expect(payrollDocument(book.db, document.id)!.state).toBe("Paid");
  });
  it("matches an existing payroll bank movement without a second posting and refuses matched reversal", () => {
    const { document } = approve();
    const paid = value(recordPayrollPayment(ctx(), payment(document)));
    const statementId = book.db
      .insert(schema.bankStatements)
      .values({
        originalFilename: "fixture.pdf",
        storedFilePath: "fixture.pdf",
        accountId: book.bank,
        uploadedBy: 1,
        extractionState: StatementExtractionState.Ready,
      })
      .returning()
      .get().id;
    const lineId = book.db
      .insert(schema.bankStatementLines)
      .values({
        statementId,
        date,
        amount: 100,
        direction: StatementDirection.Out,
        description: "Private bank memo",
      })
      .returning()
      .get().id;
    const bankMovement = getRecord(book.db, paid.recordId)!.movements.find(
      (m) => m.accountId === book.bank,
    )!;
    replaceMovementAllocations(book.db, ctx().locals, bankMovement.id, [
      { lineId, amount: 100 },
    ]);
    expect(count(schema.ledgerRecords)).toBe(2);
    expect(
      reversePayrollPayment(ctx(), {
        recordId: paid.recordId,
        reason: "Attempt matched recording correction",
      }).ok,
    ).toBe(false);
    expect(payrollDocument(book.db, document.id)!.state).toBe("Paid");
  });
  it("rolls back posting, reference allocation, links and notifications on a late approval failure", () => {
    const document = value(savePayrollDraft(ctx(), { draft: draft() }));
    const preview = value(previewPayrollApproval(ctx(), document.id));
    const ledgerBefore = count(schema.ledgerRecords),
      sequencesBefore = book.db.select().from(schema.appSequences).all();
    const emitted: unknown[] = [];
    const capture = (payload: unknown) => emitted.push(payload);
    ledgerEvents.on("record-update", capture);
    payrollEvents.on("refresh", capture);
    book.raw.exec(
      "CREATE TRIGGER payroll_fail BEFORE INSERT ON payroll_history WHEN NEW.action = 'approve' BEGIN SELECT RAISE(ABORT, 'fixture late failure'); END",
    );
    try {
      expect(() =>
        approvePayroll(ctx(), {
          documentId: document.id,
          expectedVersion: document.version,
          fingerprint: preview.fingerprint,
          reviewed: true,
        }),
      ).toThrow("fixture late failure");
    } finally {
      ledgerEvents.off("record-update", capture);
      payrollEvents.off("refresh", capture);
    }
    expect(count(schema.ledgerRecords)).toBe(ledgerBefore);
    expect(book.db.select().from(schema.appSequences).all()).toEqual(
      sequencesBefore,
    );
    expect(payrollDocument(book.db, document.id)!.snapshot).toBeNull();
    expect(book.db.select().from(schema.payrollObligations).all()).toHaveLength(
      0,
    );
    expect(emitted).toHaveLength(0);
  });
  it("requires independent opt-in read/write permissions and denies credentials", () => {
    const writeOnly = { ...ctx(), locals: localsFor(["payroll.approve"]) };
    expect(previewPayrollApproval(writeOnly, 1)).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(
      readPayroll({ ...ctx(), locals: localsFor(["records.read"]) }),
    ).toMatchObject({ ok: false, code: "FORBIDDEN" });
    const token = {
      ...ctx(),
      locals: {
        ...ctx().locals,
        credential: { kind: "pat" as const, tokenId: 1 },
      },
    };
    expect(readPayroll(token)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(
      readPayrollSetup({ ...ctx(), locals: localsFor(["payroll.read"]) }).ok,
    ).toBe(true);
    expect(
      savePayrollMapping(
        { ...ctx(), locals: localsFor(["payroll.read"]) },
        { kind: "salary" },
      ),
    ).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });
  it("keeps PII and private transfer references out of generic records and audits", () => {
    const { document } = approve();
    value(recordPayrollPayment(ctx(), payment(document)));
    const generic = JSON.stringify({
      records: book.db.select().from(schema.ledgerRecords).all(),
      search: book.db.select().from(schema.recordSearchText).all(),
      audit: book.db.select().from(schema.auditLog).all(),
    });
    for (const secret of [
      "Private Worker",
      "Frozen worker address",
      "PRIVATE BANK REF",
      "Eligibility reviewed",
      "Fixed wage fixture",
    ])
      expect(generic).not.toContain(secret);
    expect(payrollDocument(book.db, document.id)!.payments[0].reference).toBe(
      "PRIVATE BANK REF",
    );
  });
  it("shows paid wages independently of outstanding agency remittances on the payslip", async () => {
    const agency = book.db
      .insert(schema.contacts)
      .values({ legalName: "EPF fixture", entityType: 2 })
      .returning()
      .get().id;
    value(
      savePayrollMapping(ctx(), {
        kind: "epf",
        label: "EPF",
        expenseAccountId: null,
        liabilityAccountId: account(
          "EPF payable",
          AccountType.Liability,
          AccountSubType.AccruedLiabilities,
        ),
        payeeContactId: agency,
      }),
    );
    const input = draft();
    addRemittance(input, "epf", "10.00", "10.00");
    input.items.push({
      itemId: item("Additional employer pension", "contribution", "epf").id,
      assessment: "amount",
      amount: "5.00",
      reason: "",
    });
    const { document } = approve(input);
    value(recordPayrollPayment(ctx(), payment(document, "90.00")));
    const paidWages = payrollDocument(book.db, document.id)!;
    expect(paidWages.state).toBe("Part paid");
    expect(
      paidWages.obligations.find((o) => o.kind === "epf")!.outstandingMinor,
    ).toBe(2500);
    const pdf = await getDocumentProxy(
      new Uint8Array(await payrollPdf(paidWages)),
    );
    const { items } = await extractTextItems(pdf);
    const text = items
      .flat()
      .map((i) => i.str)
      .join(" ")
      .replace(/\s+/g, " ");
    await pdf.destroy();
    const firstPage = items[0];
    const earnings = firstPage.find((i) => i.str === "Earnings")!;
    const deductions = firstPage.find((i) => i.str === "Deductions")!;
    const gross = firstPage.find((i) => i.str === "Gross wages")!;
    const withheld = firstPage.find((i) => i.str === "Total deductions")!;
    const net = firstPage.find((i) => i.str === "Net pay")!;
    expect(earnings.y).toBeCloseTo(deductions.y);
    expect(earnings.x).toBeLessThan(deductions.x);
    expect(gross.y).toBeCloseTo(withheld.y);
    expect(net.y).toBeLessThan(withheld.y);
    expect(text).toContain("Current wage payment status: Paid");
    expect(text).toContain("Wages outstanding 0.00");
    expect(text).toContain("Employee Employer Total EPF 10.00 15.00 25.00");
    expect(text).toContain("Additional employer pension 5.00");
    expect(text).toContain("Total employer cost 115.00");
  }, 20_000);

  it("renders frozen issued particulars and a separately derived payment view", async () => {
    const { document } = approve();
    book.db
      .update(schema.contacts)
      .set({ legalName: "Changed worker" })
      .where(eq(schema.contacts.id, worker))
      .run();
    const buffer = await payrollPdf(payrollDocument(book.db, document.id)!);
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { items } = await extractTextItems(pdf);
    const text = items
      .flat()
      .map((i) => i.str)
      .join(" ")
      .replace(/\s+/g, " ");
    await pdf.destroy();
    expect(text).toContain("Private Worker");
    expect(text).not.toContain("Changed worker");
    expect(text).toContain("Current wage payment status: Unpaid");
    expect(text).toContain("Base wages 100.00 Gross wages 100.00");
    expect(text).toContain("Net pay 100.00 MYR");
  }, 20_000);

  it("repeats table headings and the void stamp on multi-page payslips", async () => {
    const { document } = approve();
    const issued = payrollDocument(book.db, document.id)!;
    const snapshot = issued.snapshot!;
    const components = Array.from({ length: 80 }, (_, i) => ({
      itemId: `earning-${i}`,
      name: `Supplement ${(i + 1).toString().padStart(2, "0")}`,
      type: "earning" as const,
      amountMinor: 100,
      expenseAccountId: null,
      remittanceKey: null,
    }));
    const buffer = await payrollPdf({
      ...issued,
      voided: true,
      snapshot: {
        ...snapshot,
        components,
        grossMinor: 18_000,
        netMinor: 18_000,
        employerCostMinor: 18_000,
      },
    });
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { items } = await extractTextItems(pdf);
    await pdf.destroy();
    const pages = items.map((page) =>
      page
        .map((item) => item.str)
        .join(" ")
        .replace(/\s+/g, " "),
    );
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]).toContain("Base wages 100.00");
    expect(pages[1]).toContain("Earnings Amount (MYR) Deductions Amount (MYR)");
    expect(pages.join(" ")).toContain("Supplement 80 1.00 Gross wages 180.00");
    expect(pages.join(" ")).toContain("Net pay 180.00 MYR");
    for (const [index, page] of pages.entries()) {
      expect(page).toContain(`Page ${index + 1} of ${pages.length}`);
      expect(page).toMatch(/\bVOID\b/);
    }
  }, 20_000);
  it("supports manual components and aggregate remittance across documents without duplicating expenses", () => {
    const agency = book.db
      .insert(schema.contacts)
      .values({ legalName: "Agency fixture", entityType: 2 })
      .returning()
      .get().id;
    for (const kind of ["epf", "socso", "eis"] as const)
      value(
        savePayrollMapping(ctx(), {
          kind,
          label: kind.toUpperCase(),
          expenseAccountId: null,
          liabilityAccountId: account(
            `${kind} payable`,
            AccountType.Liability,
            AccountSubType.AccruedLiabilities,
          ),
          payeeContactId: agency,
        }),
      );
    const input = draft("500.00");
    addRemittance(input, "epf", "50.00", "70.00");
    addRemittance(input, "socso", "9.00", "4.00");
    addRemittance(input, "eis", "1.00", "1.00");
    const preparer = {
      ...ctx(),
      locals: localsFor(["payroll.read", "payroll.draft"]),
    };
    const summary = value(previewPayrollDraft(preparer, input));
    const updated = value(
      previewPayrollDraft(preparer, {
        ...input,
        items: input.items.map((line, index) =>
          index === 1 ? { ...line, amount: "80.00" } : line,
        ),
      }),
    );
    expect(summary).toMatchObject({
      netMinor: 44000,
      employerCostMinor: 57500,
    });
    expect(updated).toMatchObject({
      netMinor: 44000,
      employerCostMinor: 58500,
    });
    expect(value(readPayroll(preparer))).toEqual([]);
    expect(
      previewPayrollDraft(
        { ...ctx(), locals: localsFor(["payroll.read"]) },
        input,
      ),
    ).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
    const first = approve(input).document,
      second = approve(input).document;
    expect(first.snapshot).toMatchObject({
      grossMinor: 50000,
      netMinor: 44000,
      employerCostMinor: 57500,
    });
    const schemeObligations = [
      ...first.obligations,
      ...second.obligations,
    ].filter((o) => o.kind !== "salary");
    const paymentResult = value(
      recordPayrollPayment(ctx(), {
        operationKey: "mixed-scheme-remittance",
        date,
        bankAccountId: book.bank,
        payeeContactId: agency,
        reference: "Agency actual debit",
        allocations: schemeObligations.map((o) => ({
          obligationId: o.id,
          amount: (o.amountMinor / 100).toFixed(2),
        })),
      }),
    );
    const record = getRecord(book.db, paymentResult.recordId)!;
    expect(
      record.movements.filter((m) => m.accountId === book.bank),
    ).toMatchObject([{ amountMinor: -27000 }]);
    expect(record.movements).toHaveLength(4);
    expect(payrollDocument(book.db, first.id)!.outstandingMinor).toBe(44000);
    expect(
      payrollReconciliation(book.db).every((r) => r.differenceMinor === 0),
    ).toBe(true);
  });
});

describe("savePayrollSetup (settings page single save)", () => {
  const setup = () => value(readPayrollSetup(ctx()));
  const historyRows = () =>
    book.db
      .select({ n: sql<number>`count(*)` })
      .from(schema.payrollHistory)
      .get()!.n;
  function base(overrides: Record<string, unknown> = {}) {
    const current = setup();
    const salaryRow = current.mappings.find((m) => m.kind === "salary")!;
    return {
      revision: current.revision,
      salary: {
        expenseAccountId: salaryRow.expenseAccountId,
        liabilityAccountId: salaryRow.liabilityAccountId,
      },
      groups: current.mappings
        .filter((m) => m.kind !== "salary")
        .map(({ kind, label, liabilityAccountId, payeeContactId }) => ({
          kind,
          label,
          liabilityAccountId,
          payeeContactId,
        })),
      items: current.items.map(({ id, ...rest }) => ({ id, ...rest })),
      ...overrides,
    };
  }
  const liability = (name: string) =>
    account(name, AccountType.Liability, AccountSubType.AccruedLiabilities);

  it("creates a group and an item that points at it in one save", () => {
    const epf = liability("EPF payable");
    const result = value(
      savePayrollSetup(
        ctx(),
        base({
          groups: [
            {
              tempKey: "new-1",
              label: "KWSP",
              liabilityAccountId: epf,
              payeeContactId: worker,
            },
          ],
          items: [
            {
              tempKey: "new-2",
              name: "EPF",
              type: "deduction",
              expenseAccountId: null,
              remittanceKey: "new-1",
              requiredReview: false,
              active: true,
            },
          ],
        }),
      ),
    );
    const after = setup();
    const group = after.mappings.find((m) => m.label === "KWSP")!;
    expect(group.kind).not.toBe("new-1");
    expect(after.items).toHaveLength(1);
    expect(after.items[0]).toMatchObject({
      name: "EPF",
      remittanceKey: group.kind,
    });
    expect(result.revision).toBe(after.revision);
  });

  it("rolls back every change when a later row is refused", () => {
    const newWages = liability("New wages payable");
    const used = liability("Used liability");
    value(setOpeningBalance(book.db, used, 1, { amountMinor: 10000, date }));
    const before = setup();
    expect(
      savePayrollSetup(
        ctx(),
        base({
          salary: {
            expenseAccountId: book.expense,
            liabilityAccountId: newWages,
          },
          groups: [
            {
              tempKey: "new-1",
              label: "SOCSO",
              liabilityAccountId: used,
              payeeContactId: worker,
            },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, code: "REFUSED" });
    const after = setup();
    expect(after.mappings).toEqual(before.mappings);
    expect(after.revision).toBe(before.revision);
  });

  it("refuses a save made against settings that changed since loading", () => {
    const stale = base();
    item("Bonus", "earning");
    expect(savePayrollSetup(ctx(), stale)).toMatchObject({
      ok: false,
      code: "CONFLICT",
    });
  });

  it("cannot remove system items by omission and refuses unknown or mutated system IDs", () => {
    selectMalaysia();
    const visible = setup().items;
    const pcb = visible.find((item) => item.id === "my-pcb")!;
    value(savePayrollSetup(ctx(), base({ items: [] })));
    expect(setup().items).toEqual(visible);
    expect(
      savePayrollSetup(ctx(), base({ items: [{ ...pcb, id: "made-up" }] })),
    ).toMatchObject({ ok: false });
    expect(
      savePayrollSetup(
        ctx(),
        base({ items: [{ ...pcb, type: "contribution" }] }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      savePayrollSetup(
        ctx(),
        base({ items: [{ ...pcb, requiredReview: false }] }),
      ),
    ).toMatchObject({ ok: false });
    const stale = base({ items: [{ ...pcb, active: false }] });
    setSetting(book.db, SETTING_KEYS.companyCountry, "SG");
    expect(savePayrollSetup(ctx(), stale)).toMatchObject({
      ok: false,
      code: "CONFLICT",
    });
  });

  it("writes nothing when nothing changed", () => {
    item("Bonus", "earning");
    const before = historyRows();
    value(savePayrollSetup(ctx(), base()));
    expect(historyRows()).toBe(before);
  });
});
