import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractText, getDocumentProxy } from "unpdf";
import {
  AccountSubType,
  type AccountSubTypeCode,
  type AccountTypeCode,
  AccountType,
  DefaultAccountPurpose,
  EntityType,
  Role,
} from "$lib/enums.js";
import type { PurchaseDraft } from "$lib/purchase-orders.js";
import * as schema from "../db/schema.js";
import { migrateBook } from "../db/migrate-book.js";
import type { LedgerDb } from "../ledger/types.js";
import { createAccount } from "../services/accounts.js";
import { createRecord } from "../services/ledger.js";
import { createSettlements } from "../services/settlements.js";
import { setSetting, SETTING_KEYS } from "../settings.js";
import { findOrder, purchaseOrderDetail } from "./queries.js";
import { purchaseActionSchema, type PurchaseAction } from "./schema.js";
import {
  changePurchaseOrder,
  createPurchaseOrder,
  issuePurchaseOrder,
} from "./service.js";

const user = 1;
const date = "2026-12-20";
const key = "68ba1373-957d-43fd-b218-4192a231e739";

let raw: Database;
let db: LedgerDb;
let supplier: number;

beforeEach(() => {
  raw = new Database(":memory:");
  migrateBook(raw);
  raw.exec("PRAGMA foreign_keys = ON");
  db = drizzle(raw, { schema }) as unknown as LedgerDb;
  db.insert(schema.users)
    .values({ username: "test", email: "test@test", passwordHash: "x" })
    .run();
  supplier = db
    .insert(schema.contacts)
    .values({ entityType: EntityType.Business, legalName: "Filament Supplier" })
    .returning({ id: schema.contacts.id })
    .get().id;
  db.insert(schema.contactRoles)
    .values({ contactId: supplier, role: Role.Supplier })
    .run();
});

afterEach(() => raw.close());

function draft(): PurchaseDraft {
  return {
    supplierId: supplier,
    issueDate: date,
    deliveryDate: "2026-12-28",
    currency: "USD",
    reference: "Quote 100",
    shipTo: "Receiving, Kuala Lumpur",
    incoterm: "FOB Shenzhen Incoterms 2020",
    terms: "30 percent deposit",
    notes: "",
    lines: [
      {
        key,
        sku: "PLA-BLK-1",
        description: "Black PLA 1.75 mm",
        unit: "spool",
        quantity: "100",
        unitPrice: "8.005",
      },
    ],
  };
}

function change(order: number, input: unknown) {
  const action = purchaseActionSchema.parse(input) as Exclude<
    PurchaseAction,
    { action: "issue" }
  >;
  changePurchaseOrder(db, order, findOrder(db, order)!.version, user, action);
}

function detail(id: number) {
  return purchaseOrderDetail(db, findOrder(db, id)!, true);
}

function account(
  name: string,
  type: AccountTypeCode,
  subType?: AccountSubTypeCode,
) {
  const result = createAccount(db, user, { name, type, subType });
  if (!result.ok) throw new Error(result.reason);
  return result.value.id;
}

function bookAccounts() {
  const payable = account(
    "Payables",
    AccountType.Liability,
    AccountSubType.AccountsPayable,
  );
  const receivable = account(
    "Receivables",
    AccountType.Asset,
    AccountSubType.Receivable,
  );
  for (const [purpose, accountId] of [
    [DefaultAccountPurpose.Payable, payable],
    [DefaultAccountPurpose.Receivable, receivable],
  ]) {
    db.insert(schema.accountDefaults).values({ purpose, accountId }).run();
  }
  return {
    bank: account("Bank", AccountType.Asset, AccountSubType.Bank),
    expense: account("Materials", AccountType.Expense),
  };
}

function payable(categoryAccountId: number, amount: number) {
  const result = createRecord(db, user, {
    kind: "expense",
    date,
    description: "Supplier bill",
    contactId: supplier,
    amount,
    currency: "USD",
    exchangeRate: 1,
    categoryAccountId,
    paidFromAccountId: null,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

function receive(id: number, accepted: string, rejected = "0") {
  change(id, {
    action: "receive",
    date,
    shipment: "Container 1",
    notes: "",
    lines: [{ key, accepted, rejected, lot: "Lot 1" }],
  });
}

describe("purchase order documents", () => {
  it("issues once on competing requests, preserves the original and posts nothing", async () => {
    setSetting(db, SETTING_KEYS.companyName, "Akaun Test Buyer");
    const order = createPurchaseOrder(db, user, draft());
    await Promise.all([
      issuePurchaseOrder(db, order, 1, user),
      issuePurchaseOrder(db, order, 1, user),
    ]);
    const original = db.select().from(schema.purchaseOrderRevisions).get()!;
    expect(original.number).toMatch(/^PO/);
    expect(original.document.totalMinor).toBe(80050);
    expect(detail(order).revisions).toHaveLength(1);
    const pdf = await getDocumentProxy(new Uint8Array(original.pdf));
    const text = (await extractText(pdf)).text.join(" ");
    await pdf.destroy();
    for (const fragment of [
      "Akaun Test Buyer",
      "Purchase order",
      "Supplier",
      "1.75 mm",
      "PLA-BLK-1",
      "8.005",
      "FOB Shenzhen",
      "Receiving, Kuala Lumpur",
    ]) {
      expect(text).toContain(fragment);
    }
    change(order, { action: "send" });
    receive(order, "60");
    const amendment = draft();
    amendment.lines[0].quantity = "59";
    expect(() =>
      change(order, {
        action: "save",
        draft: amendment,
        reason: "Supplier changed quantity",
      }),
    ).toThrow(/already accepted/);
    amendment.lines[0].quantity = "120";
    change(order, {
      action: "save",
      draft: amendment,
      reason: "Supplier changed quantity",
    });
    setSetting(db, SETTING_KEYS.companyName, "Later brand");
    await issuePurchaseOrder(db, order, findOrder(db, order)!.version, user);
    const history = db.select().from(schema.purchaseOrderRevisions).all();
    expect(history).toHaveLength(2);
    expect(history[0].pdf).toEqual(original.pdf);
    expect(history[1].number).toBe(original.number + "-R1");
    expect(detail(order).progress[0]).toMatchObject({
      ordered: 120000,
      accepted: 60000,
      remaining: 60000,
    });
    expect(db.select().from(schema.ledgerRecords).all()).toHaveLength(0);
  }, 20000);

  it("keeps every PO line and totals in the compact template across pages", async () => {
    setSetting(db, SETTING_KEYS.pdfQuotationLayoutKey, "compact");
    const orderDraft = draft();
    orderDraft.lines = Array.from({ length: 50 }, (_, index) => ({
      ...orderDraft.lines[0],
      key: crypto.randomUUID(),
      description: `Filament ${index + 1} in dedicated packaging`,
    }));
    const id = createPurchaseOrder(db, user, orderDraft);
    await issuePurchaseOrder(db, id, 1, user);
    const revision = db.select().from(schema.purchaseOrderRevisions).get()!;
    const pdf = await getDocumentProxy(new Uint8Array(revision.pdf));
    const { text } = await extractText(pdf);
    await pdf.destroy();
    expect(text.length).toBeGreaterThan(1);
    expect(text.join(" ")).toContain("PURCHASE ORDER");
    for (const line of orderDraft.lines)
      expect(text.join(" ")).toContain(line.description);
    expect(text.join(" ")).toContain("40,025.00");
  }, 20000);
});

describe("purchase order matching", () => {
  it("blocks allocating payment before receipt or exception clearance and tracks late charges once", async () => {
    const accounts = bookAccounts();
    const orderDraft = draft();
    orderDraft.lines[0].unitPrice = "8";
    const order = createPurchaseOrder(db, user, orderDraft);
    await issuePurchaseOrder(db, order, 1, user);
    receive(order, "60", "2");
    expect(() => receive(order, "41")).toThrow(/exceeds/);
    const bill = payable(accounts.expense, 800);
    change(order, {
      action: "link-bill",
      recordId: bill.id,
      invoiceNumber: "INV-7",
      lines: [{ key, quantity: "100", unitPrice: "8" }],
    });
    const linked = detail(order).billing[0];
    expect(linked.issues).toEqual([
      "Black PLA 1.75 mm has 40 billed before receipt.",
    ]);
    const payment = createRecord(db, user, {
      kind: "payment",
      date,
      description: "Supplier payment",
      contactId: supplier,
      direction: "we-pay",
      paidFromAccountId: accounts.bank,
      amount: 800,
      currency: "USD",
      exchangeRate: 1,
    });
    if (!payment.ok) throw new Error(payment.reason);
    const owedMovementId = bill.movements.find(
      (movement) => movement.amountMinor < 0,
    )!.id;
    const paidMovement = payment.value.movements.find(
      (movement) => movement.amountMinor > 0,
    )!.id;
    const allocate = () =>
      createSettlements(db, user, paidMovement, [
        { owedMovementId, amountMinor: 80000 },
      ]);
    expect(allocate()).toMatchObject({
      ok: false,
      reason: expect.stringContaining("purchase order exception"),
    });
    change(order, {
      action: "clear-bill",
      linkId: linked.id,
      reason: "Supplier requires settlement before the remainder ships.",
    });
    expect(detail(order).billing[0]).toMatchObject({
      flagged: false,
      clearance: expect.any(String),
    });
    change(order, {
      action: "reverse-receipt",
      receiptId: detail(order).receipts[0].id,
      reason: "Correct the carrier count.",
    });
    expect(allocate().ok).toBe(false);
    receive(order, "100");
    expect(allocate().ok).toBe(true);
    expect(detail(order).billing[0].paid).toBe(true);

    const duplicate = payable(accounts.expense, 800);
    expect(() =>
      change(order, {
        action: "link-bill",
        invoiceNumber: "inv-7",
        recordId: duplicate.id,
        lines: [{ key, quantity: "1", unitPrice: "8" }],
      }),
    ).toThrow(/invoice number is already linked/);
    const freight = payable(accounts.expense, 100);
    change(order, {
      action: "link-charge",
      recordId: freight.id,
      kind: "Freight",
      shipment: "Container 1",
    });
    expect(() =>
      change(order, {
        action: "link-charge",
        recordId: bill.id,
        kind: "Brokerage",
        shipment: "Container 1",
      }),
    ).toThrow(/already linked/);
    expect(detail(order).costs).toMatchObject({
      supplierBillMinor: 80000,
      chargeMinor: 10000,
      totalMinor: 90000,
    });
    expect(detail(order).progress[0]).toMatchObject({
      accepted: 100000,
      billed: 100000,
      remaining: 0,
    });
    db.delete(schema.ledgerRecords)
      .where(eq(schema.ledgerRecords.id, freight.id))
      .run();
    expect(detail(order).costs).toMatchObject({
      chargeMinor: 0,
      totalMinor: 80000,
    });
  });
});
