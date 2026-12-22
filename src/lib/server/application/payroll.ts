import { createHash, randomUUID } from "node:crypto";
import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { AccountSubType, AccountType, EntityType, Role } from "$lib/enums.js";
import {
  MAX_PAY_ITEMS,
  PAY_ITEM_TYPES,
  type PayrollDraft,
  type PayrollLine,
  payrollDraftSchema,
  type PayrollSnapshot,
} from "$lib/payroll.js";
import {
  MALAYSIA_PAY_ITEMS,
  MALAYSIA_RULE_VERSION,
  calculateMalaysiaPayroll,
  hasMalaysiaPayItems,
  isMalaysiaPayItem,
  malaysiaPayrollMonth,
  type MalaysiaYearToDate,
} from "$lib/payroll/malaysia.js";
import {
  accounts,
  accountDefaults,
  contacts,
  contactRoles,
  ledgerMovements,
  ledgerRecords,
  payrollControls,
  payrollDocuments,
  payrollHistory,
  payrollItems,
  payrollMappings,
  payrollObligations,
  payrollPaymentRecords,
} from "../db/schema.js";
import { actor, requirePermissions, type AppContext } from "./context.js";
import { fail, ok, Rollback, type AppResult } from "./result.js";
import { withClosingRefusal } from "./closing-refusal.js";
import { withPayrollWrite } from "../payroll-ownership.js";
import { runUnitOfWork, DeferrableEmitter } from "../unit-of-work.js";
import { formatMinor, parseMinor, toMinor } from "../ledger/money.js";
import { getSetting, SETTING_KEYS } from "../settings.js";
import {
  createRecord,
  voidRecordInTransaction,
  type DeferredEmits,
} from "../services/ledger.js";
import { getRecord, lockStateFor } from "../queries/ledger.js";
import { createSettlements } from "../services/settlements.js";
import { reverseSettlement } from "../queries/settlements.js";
import {
  payrollDocument,
  listPayrollDocuments,
  payrollActivePaymentAllocations,
  payrollReconciliation,
} from "../queries/payroll.js";
import { nextNumber } from "../running-number.js";
import { assertDatesOpen, closedThrough } from "../closing/policy.js";
import { can } from "../permissions.js";

export const payrollEvents = new DeferrableEmitter();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const id = z.number().int().positive();
const mappingSchema = z.object({
  kind: z.string().trim().min(1).max(80).optional(),
  label: z.string().trim().min(1).max(100),
  expenseAccountId: id.nullable(),
  liabilityAccountId: id,
  payeeContactId: id.nullable(),
});
function refuse(reason: string): never {
  throw new Rollback(fail("REFUSED", reason));
}
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new Rollback({
      ...fail(
        "INVALID_INPUT",
        result.error.issues[0]?.message ?? "Invalid payroll input.",
      ),
      issues: result.error.issues,
    });
  return result.data;
}
function access(
  ctx: AppContext,
  ability: "read" | "draft" | "approve" | "pay" | "correct" | "settings",
) {
  if (ctx.locals.credential || ctx.locals.oauth)
    return fail("FORBIDDEN", "Payroll requires a browser session.");
  return requirePermissions(ctx, ["payroll.read", `payroll.${ability}`]);
}
function perform<T>(
  ctx: AppContext,
  ability: Parameters<typeof access>[1],
  work: (pending: DeferredEmits) => T,
  notify = ability !== "read",
): AppResult<T> {
  const denied = access(ctx, ability);
  if (denied) return denied;
  try {
    return withClosingRefusal(() =>
      runUnitOfWork("write", () =>
        ctx.db.transaction(
          () =>
            withPayrollWrite(() => {
              const pending: DeferredEmits = [];
              const result = work(pending);
              for (const emit of pending) emit();
              if (notify) payrollEvents.emit("refresh", {});
              return ok(result);
            }),
          { behavior: ability === "read" ? "deferred" : "immediate" },
        ),
      ),
    );
  } catch (error) {
    if (error instanceof Rollback) return error.failure;
    throw error;
  }
}
function must<T>(
  result: { ok: true; value: T } | { ok: false; reason: string },
): T {
  if (!result.ok) return refuse(result.reason);
  return result.value;
}
function doc(ctx: AppContext, documentId: number) {
  parse(id, documentId);
  const result = payrollDocument(ctx.db, documentId);
  if (!result)
    throw new Rollback(
      fail("NOT_FOUND", "That payroll document no longer exists."),
    );
  return result;
}
function version(actual: string, expected: string) {
  if (expected !== actual)
    throw new Rollback({
      ...fail("CONFLICT", "Payroll changed. Refresh and review it again."),
      currentVersion: actual,
    });
}
function minor(amount: string): number {
  const parsed = parseMinor(amount);
  if (!parsed.ok) return refuse(parsed.message);
  if (parsed.minor < 0) return refuse("Payroll amounts cannot be negative.");
  return parsed.minor;
}
function safe(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    return refuse("Payroll totals are negative or too large.");
  return value;
}
function activeAccount(ctx: AppContext, accountId: number, type: number) {
  const row = ctx.db
    .select()
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  if (!row || row.type !== type || row.archivedAt || row.mergedIntoAccountId)
    return refuse("Choose an active payroll account of the correct type.");
  return row;
}
function history(
  ctx: AppContext,
  action: string,
  documentId: number | null,
  recordId: number | null = null,
  reason = "",
) {
  ctx.db
    .insert(payrollHistory)
    .values({ action, documentId, recordId, reason, actorId: actor(ctx) })
    .run();
}

export function readPayroll(
  ctx: AppContext,
  documentId?: number,
  beforeId?: number,
) {
  return perform(ctx, "read", () =>
    documentId === undefined
      ? listPayrollDocuments(
          ctx.db,
          beforeId === undefined ? undefined : parse(id, beforeId),
        )
      : [doc(ctx, documentId)],
  );
}

export function readPayrollSetup(ctx: AppContext) {
  return perform(ctx, "read", () => ({
    mappings: ctx.db
      .select()
      .from(payrollMappings)
      .orderBy(payrollMappings.label, payrollMappings.kind)
      .all(),
    items: ctx.db
      .select()
      .from(payrollItems)
      .orderBy(payrollItems.name, payrollItems.id)
      .all(),
    reconciliation: payrollReconciliation(ctx.db),
    workers: ctx.db
      .select({ id: contacts.id, name: contacts.legalName })
      .from(contacts)
      .innerJoin(contactRoles, eq(contactRoles.contactId, contacts.id))
      .where(
        and(
          eq(contacts.entityType, EntityType.Individual),
          eq(contactRoles.role, Role.Employee),
        ),
      )
      .all(),
    accounts: ctx.db
      .select({
        id: accounts.id,
        name: accounts.name,
        type: accounts.type,
        subType: accounts.subType,
      })
      .from(accounts)
      .where(
        sql`${accounts.archivedAt} IS NULL AND ${accounts.mergedIntoAccountId} IS NULL`,
      )
      .all(),
    payees: can(ctx.locals, "payroll.settings")
      ? ctx.db
          .select({ id: contacts.id, name: contacts.legalName })
          .from(contacts)
          .all()
      : [],
    permissions: Object.fromEntries(
      ["draft", "approve", "pay", "correct", "settings"].map((v) => [
        v,
        can(ctx.locals, `payroll.${v}` as "payroll.draft"),
      ]),
    ),
  }));
}

export function savePayrollMapping(ctx: AppContext, input: unknown) {
  return perform(ctx, "settings", () => {
    const fields = parse(mappingSchema, input);
    const mapping = { ...fields, kind: fields.kind ?? randomUUID() };
    if (mapping.kind !== "salary" && mapping.expenseAccountId)
      return refuse("Set expense accounts on the pay items that use them.");
    const liability = activeAccount(
      ctx,
      mapping.liabilityAccountId,
      AccountType.Liability,
    );
    if (
      ![
        AccountSubType.AccruedLiabilities,
        AccountSubType.OtherCurrentLiability,
        AccountSubType.TaxPayable,
      ].includes(liability.subType as 10)
    )
      return refuse(
        "Use an accrued, other current, or tax liability for payroll.",
      );
    if (
      ctx.db
        .select()
        .from(accountDefaults)
        .where(eq(accountDefaults.accountId, liability.id))
        .get()
    )
      return refuse(
        "Payroll liabilities must be separate from shared default accounts.",
      );
    if (mapping.expenseAccountId)
      activeAccount(ctx, mapping.expenseAccountId, AccountType.Expense);
    if (
      mapping.kind === "salary" &&
      (!mapping.expenseAccountId || mapping.payeeContactId !== null)
    )
      return refuse(
        "Salary needs a wage expense mapping; its payee is the worker.",
      );
    if (
      mapping.kind !== "salary" &&
      (!mapping.payeeContactId ||
        !ctx.db
          .select()
          .from(contacts)
          .where(eq(contacts.id, mapping.payeeContactId))
          .get())
    )
      return refuse("Choose the recipient for this remittance.");
    const control = ctx.db
      .select()
      .from(payrollControls)
      .where(eq(payrollControls.accountId, liability.id))
      .get();
    if (control && control.kind !== mapping.kind)
      return refuse(
        "Use a separate payroll liability account for each remittance group.",
      );
    if (!control) {
      if (
        ctx.db
          .select()
          .from(ledgerMovements)
          .where(eq(ledgerMovements.accountId, liability.id))
          .get()
      )
        return refuse(
          "This account has existing movements. Use a new payroll liability account; existing payroll balances need a reviewed opening reconciliation.",
        );
      ctx.db
        .insert(payrollControls)
        .values({ accountId: liability.id, kind: mapping.kind })
        .run();
    }
    ctx.db
      .insert(payrollMappings)
      .values(mapping)
      .onConflictDoUpdate({ target: payrollMappings.kind, set: mapping })
      .run();
    history(ctx, "mapping", null);
    return mapping;
  });
}

const itemSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(100),
  type: z.enum(PAY_ITEM_TYPES),
  requiredReview: z.boolean(),
  active: z.boolean(),
  expenseAccountId: id.nullable(),
  remittanceKey: z.string().min(1).max(80).nullable(),
});

export function savePayrollItem(ctx: AppContext, input: unknown) {
  return perform(ctx, "settings", () => {
    const item = parse(itemSchema, input);
    if (item.id) {
      const current = ctx.db
        .select()
        .from(payrollItems)
        .where(eq(payrollItems.id, item.id))
        .get();
      if (!current) return refuse("That pay item no longer exists.");
      if (current.type !== item.type)
        return refuse("Create a new pay item to change its type.");
    }
    if (item.type === "deduction" && item.expenseAccountId)
      return refuse("Employee deductions do not use an expense account.");
    if (item.type === "earning" && item.remittanceKey)
      return refuse("Earnings are paid to the employee.");
    if (item.expenseAccountId)
      activeAccount(ctx, item.expenseAccountId, AccountType.Expense);
    if (
      item.remittanceKey &&
      (item.remittanceKey === "salary" ||
        !ctx.db
          .select()
          .from(payrollMappings)
          .where(eq(payrollMappings.kind, item.remittanceKey))
          .get())
    )
      return refuse("Choose an existing remittance group.");
    if (item.active && item.requiredReview) {
      const required = ctx.db
        .select({ id: payrollItems.id })
        .from(payrollItems)
        .where(
          and(
            eq(payrollItems.active, true),
            eq(payrollItems.requiredReview, true),
          ),
        )
        .all();
      if (required.filter((row) => row.id !== item.id).length >= MAX_PAY_ITEMS)
        return refuse(
          "This book already has the maximum number of required pay items.",
        );
    }
    const row = { ...item, id: item.id ?? randomUUID() };
    ctx.db
      .insert(payrollItems)
      .values(row)
      .onConflictDoUpdate({ target: payrollItems.id, set: row })
      .run();
    history(ctx, "pay_item", null);
    return row;
  });
}

export function installMalaysiaPayrollTemplate(ctx: AppContext) {
  return perform(ctx, "settings", () => {
    const added = ctx.db
      .insert(payrollItems)
      .values(
        MALAYSIA_PAY_ITEMS.map((item) => ({ ...item, requiredReview: true })),
      )
      .onConflictDoNothing({ target: payrollItems.id })
      .returning({ id: payrollItems.id })
      .all();
    const required = ctx.db
      .select({ id: payrollItems.id })
      .from(payrollItems)
      .where(
        and(
          eq(payrollItems.active, true),
          eq(payrollItems.requiredReview, true),
        ),
      )
      .all();
    if (required.length > MAX_PAY_ITEMS)
      return refuse(
        "There are too many required pay items to add this template.",
      );
    if (added.length) history(ctx, "malaysia_template", null);
    return { added: added.length };
  });
}

export function savePayrollDraft(ctx: AppContext, input: unknown) {
  return perform(ctx, "draft", () => {
    const value = parse(
      z.object({
        documentId: id.optional(),
        expectedVersion: z.string().optional(),
        replacesId: id.optional(),
        draft: payrollDraftSchema,
      }),
      input,
    );
    const worker = ctx.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, value.draft.workerId))
      .get();
    if (!worker) return refuse("Choose an existing employee contact.");
    let documentId: number;
    if (value.documentId) {
      const existing = doc(ctx, value.documentId);
      version(existing.version, value.expectedVersion ?? "");
      if (existing.accrualRecordId)
        return refuse(
          "Approved payroll is sealed. Void an unpaid document and create a replacement.",
        );
      ctx.db
        .update(payrollDocuments)
        .set({
          draft: value.draft,
          workerId: value.draft.workerId,
          periodStart: value.draft.periodStart,
          periodEnd: value.draft.periodEnd,
          revision: existing.revision + 1,
        })
        .where(eq(payrollDocuments.id, existing.id))
        .run();
      documentId = existing.id;
    } else {
      if (value.replacesId && !doc(ctx, value.replacesId).voided)
        return refuse("Only a voided payroll document can be replaced.");
      documentId = ctx.db
        .insert(payrollDocuments)
        .values({
          draft: value.draft,
          workerId: value.draft.workerId,
          periodStart: value.draft.periodStart,
          periodEnd: value.draft.periodEnd,
          createdBy: actor(ctx),
          replacesId: value.replacesId,
        })
        .returning()
        .get().id;
    }
    history(ctx, "draft", documentId);
    return doc(ctx, documentId);
  });
}

function issuedPayrollForYear(ctx: AppContext, workerId: number, year: string) {
  return ctx.db
    .select({ id: payrollDocuments.id })
    .from(payrollDocuments)
    .where(
      and(
        eq(payrollDocuments.workerId, workerId),
        gte(payrollDocuments.periodEnd, year + "-01-01"),
        lt(payrollDocuments.periodEnd, String(Number(year) + 1) + "-01-01"),
        isNotNull(payrollDocuments.accrualRecordId),
      ),
    )
    .orderBy(payrollDocuments.periodEnd)
    .all()
    .map((row) => doc(ctx, row.id))
    .filter((row) => !row.voided);
}

function malaysiaApproval(
  ctx: AppContext,
  draft: PayrollDraft,
  gross: number,
  issued: ReturnType<typeof issuedPayrollForYear>,
) {
  const month = draft.periodEnd.slice(0, 7);
  const year = month.slice(0, 4);
  if (!draft.malaysia || !draft.malaysia.confirmed)
    return refuse(
      "Confirm this employee meets the Malaysia automatic payroll conditions.",
    );
  if (!malaysiaPayrollMonth(month))
    return refuse(
      "The Malaysia automatic rules cover 2026 pay months. Use reviewed manual amounts for other years.",
    );
  if (
    draft.periodStart.slice(0, 7) !== month ||
    draft.accountingDate.slice(0, 7) !== month
  )
    return refuse(
      "Automatic payroll requires a single pay month with the accounting and expected payment dates in that month.",
    );
  if (draft.items.some((line) => isMalaysiaPayItem(line.itemId)))
    return refuse(
      "Remove manually entered Malaysia statutory items before using automatic calculation.",
    );
  if (
    draft.items.some(
      (line) => line.assessment === "amount" && minor(line.amount) > 0,
    )
  )
    return refuse(
      "Automatic payroll supports regular base wages only. Use manual mode when adding other pay amounts.",
    );

  if (issued.some((row) => row.periodEnd.slice(0, 7) >= month))
    return refuse(
      "Automatic payroll must be issued once per employee per month, in month order.",
    );
  const previous = issued.at(-1);
  const priorMonth =
    year + "-" + String(Number(month.slice(5)) - 1).padStart(2, "0");
  const prior = previous?.snapshot?.statutory;
  let opening: MalaysiaYearToDate = { gross: 0, epf: 0, pcb: 0 };
  let fromMonth = month;
  if (prior?.month === priorMonth) {
    if (draft.malaysia.opening)
      return refuse(
        "Clear opening balances to carry forward the prior automatic payroll.",
      );
    fromMonth = prior.fromMonth;
    const carried = issued.filter((row) => {
      const statutory = row.snapshot?.statutory;
      return (
        statutory && statutory.month >= fromMonth && statutory.month < month
      );
    });
    if (carried.length !== Number(month.slice(5)) - Number(fromMonth.slice(5)))
      return refuse(
        "A month used for PCB carry-forward was changed. Review the opening balances in manual mode.",
      );
    for (const row of carried) {
      const salary = row.obligations.find(
        (obligation) => obligation.kind === "salary",
      );
      if (
        !salary ||
        salary.outstandingMinor !== 0 ||
        !row.payments
          .filter(
            (payment) =>
              !payment.reversedAt &&
              payment.owedMovementId === salary.movementId,
          )
          .every(
            (payment) =>
              payment.date.slice(0, 7) === row.snapshot!.statutory!.month,
          )
      )
        return refuse(
          "Prior automatic wages must be fully paid in their own pay months before PCB can carry forward.",
        );
    }
    opening = prior.yearToDate;
  } else if (!month.endsWith("-01")) {
    if (!draft.malaysia.opening)
      return refuse(
        "Enter PCB opening balances for earlier months of this tax year, or issue the preceding month in Akaun.",
      );
    const amounts = draft.malaysia.opening;
    opening = {
      gross: minor(amounts.gross),
      epf: minor(amounts.epf),
      pcb: minor(amounts.pcb),
    };
  } else if (draft.malaysia.opening) {
    return refuse(
      "January starts with zero year-to-date amounts. Clear the PCB opening balances.",
    );
  }

  let amounts: ReturnType<typeof calculateMalaysiaPayroll>;
  try {
    amounts = calculateMalaysiaPayroll(month, gross, opening);
  } catch (error) {
    return refuse(
      error instanceof Error
        ? error.message
        : "Malaysia payroll amounts could not be calculated.",
    );
  }
  const lines: PayrollLine[] = MALAYSIA_PAY_ITEMS.map(({ id }) => ({
    itemId: id,
    assessment: "amount",
    amount: formatMinor(amounts[id]),
    reason: MALAYSIA_RULE_VERSION,
  }));
  return {
    lines,
    statutory: {
      rules: MALAYSIA_RULE_VERSION,
      month,
      fromMonth,
      yearToDate: {
        gross: safe(opening.gross + gross),
        epf: safe(opening.epf + amounts["my-epf-employee"]),
        pcb: safe(opening.pcb + amounts["my-pcb"]),
      },
    },
  };
}

function approval(ctx: AppContext, documentId: number) {
  const document = doc(ctx, documentId);
  if (document.accrualRecordId)
    return refuse("This payroll is already approved.");
  const draft = parse(payrollDraftSchema, document.draft);
  if (
    draft.periodStart.slice(0, 7) !== draft.periodEnd.slice(0, 7) &&
    !draft.cutoffReviewed
  )
    return refuse(
      "Review the reporting-month cut-off for this cross-month pay period before approval.",
    );
  if ((getSetting(ctx.db, SETTING_KEYS.currencyCode) ?? "MYR") !== "MYR")
    return refuse("Payroll Lite currently supports MYR books only.");
  const worker = ctx.db
    .select()
    .from(contacts)
    .where(eq(contacts.id, draft.workerId))
    .get();
  if (
    !worker ||
    worker.entityType !== EntityType.Individual ||
    !ctx.db
      .select()
      .from(contactRoles)
      .where(
        and(
          eq(contactRoles.contactId, worker.id),
          eq(contactRoles.role, Role.Employee),
        ),
      )
      .get()
  )
    return refuse(
      "Approval requires an Individual contact with the Employee role.",
    );
  assertDatesOpen(ctx.db, [draft.accountingDate]);
  let grossMinor = minor(draft.gross);
  let withheld = 0;
  let employerContributions = 0;
  const definitions = ctx.db
    .select()
    .from(payrollItems)
    .where(eq(payrollItems.active, true))
    .orderBy(payrollItems.id)
    .all();
  if (draft.malaysia && !hasMalaysiaPayItems(definitions))
    return refuse(
      "Install the Malaysia template and enable all of its items in Payroll settings.",
    );
  const month = draft.periodEnd.slice(0, 7);
  const issued = malaysiaPayrollMonth(month)
    ? issuedPayrollForYear(ctx, draft.workerId, month.slice(0, 4))
    : [];
  if (
    !draft.malaysia &&
    issued.some(
      (row) => row.snapshot?.statutory && row.snapshot.statutory.month >= month,
    )
  )
    return refuse(
      "This pay period is already covered by automatic payroll. Use the correction workflow.",
    );
  const automatic = draft.malaysia
    ? malaysiaApproval(ctx, draft, grossMinor, issued)
    : undefined;
  const effectiveLines = [...draft.items, ...(automatic?.lines ?? [])];
  const lines = new Map(effectiveLines.map((line) => [line.itemId, line]));
  const active = new Map(definitions.map((item) => [item.id, item]));
  const missing = definitions.filter(
    (item) => item.requiredReview && !lines.has(item.id),
  );
  if (missing.length)
    return refuse(
      `Review required pay items: ${missing.map((item) => item.name).join(", ")}.`,
    );
  const remittances = new Map<string, number>();
  const components: PayrollSnapshot["components"] = [];
  for (const line of effectiveLines) {
    const item = active.get(line.itemId);
    if (!item)
      return refuse(
        "Remove the unavailable pay item and review payroll again.",
      );
    if (line.assessment === "amount" && !line.amount.trim())
      return refuse(`Enter an amount for ${item.name}.`);
    const amountMinor =
      line.assessment === "not_applicable" && !line.amount.trim()
        ? 0
        : minor(line.amount);
    if (line.assessment === "not_applicable" && amountMinor)
      return refuse(
        `Clear the amount for ${item.name} when it does not apply.`,
      );
    if (!amountMinor && !line.reason)
      return refuse(`Explain why ${item.name} has no amount.`);
    if (amountMinor && item.type !== "deduction") {
      if (!item.expenseAccountId)
        return refuse(
          `Set an expense account for ${item.name} in Payroll settings.`,
        );
      activeAccount(ctx, item.expenseAccountId, AccountType.Expense);
    }
    if (amountMinor && item.type !== "earning") {
      if (!item.remittanceKey)
        return refuse(
          `Set a remittance group for ${item.name} in Payroll settings.`,
        );
      remittances.set(
        item.remittanceKey,
        safe((remittances.get(item.remittanceKey) ?? 0) + amountMinor),
      );
    }
    if (item.type === "earning") grossMinor = safe(grossMinor + amountMinor);
    if (item.type === "deduction") withheld = safe(withheld + amountMinor);
    if (item.type === "contribution")
      employerContributions = safe(employerContributions + amountMinor);
    components.push({
      itemId: item.id,
      name: item.name,
      type: item.type,
      amountMinor,
      expenseAccountId: item.expenseAccountId,
      remittanceKey: item.remittanceKey,
    });
  }
  if (!grossMinor) return refuse("Gross wages must be greater than zero.");
  const netMinor = safe(grossMinor - withheld);
  const employerCostMinor = safe(grossMinor + employerContributions);
  if (!netMinor)
    return refuse(
      "Zero-net payroll requires accountant review and is outside this release.",
    );
  if (toMinor(Number(formatMinor(employerCostMinor)), 1) !== employerCostMinor)
    return refuse(
      "The total exceeds the supported exact display amount range.",
    );
  const amounts = new Map([["salary", netMinor], ...remittances]);
  const mappings = [...amounts].map(([kind, amountMinor]) => {
    const mapping = ctx.db
      .select()
      .from(payrollMappings)
      .where(eq(payrollMappings.kind, kind))
      .get();
    if (!mapping)
      return refuse(
        "Configure the wage accounts and remittance groups in Payroll settings before approval.",
      );
    const liability = activeAccount(
      ctx,
      mapping.liabilityAccountId,
      AccountType.Liability,
    );
    if (kind === "salary") {
      if (!mapping.expenseAccountId)
        return refuse("Set a wage expense account in Payroll settings.");
      activeAccount(ctx, mapping.expenseAccountId, AccountType.Expense);
    }
    const payee = mapping.payeeContactId
      ? ctx.db
          .select()
          .from(contacts)
          .where(eq(contacts.id, mapping.payeeContactId))
          .get()
      : null;
    if (kind !== "salary" && !payee)
      return refuse("The remittance recipient no longer exists.");
    return {
      ...mapping,
      amountMinor,
      accountName: liability.name,
      payeeName: payee?.legalName ?? null,
    };
  });
  const employer = {
    name: getSetting(ctx.db, SETTING_KEYS.companyName) ?? "",
    address: getSetting(ctx.db, SETTING_KEYS.companyAddress) ?? "",
    registrationNo:
      getSetting(ctx.db, SETTING_KEYS.companyRegistrationNo) ?? "",
  };
  if (!employer.name)
    return refuse("Set the employer's company name before approving payroll.");
  const snapshot: PayrollSnapshot = {
    version: 2,
    reference: "",
    draft,
    employer,
    worker: {
      name: worker.legalName,
      address: worker.address ?? "",
      registrationNo: worker.registrationNo ?? "",
    },
    grossMinor,
    netMinor,
    employerCostMinor,
    components,
    mappings,
    statutory: automatic?.statutory,
  };
  return {
    document,
    snapshot,
    fingerprint: hash({
      version: document.version,
      snapshot,
      closedThrough: closedThrough(ctx.db),
      requiredItems: definitions
        .filter((item) => item.requiredReview)
        .map((item) => item.id),
    }),
  };
}

export function previewPayrollApproval(ctx: AppContext, documentId: number) {
  return perform(
    ctx,
    "approve",
    () => {
      const result = approval(ctx, documentId);
      return {
        version: result.document.version,
        fingerprint: result.fingerprint,
        snapshot: result.snapshot,
      };
    },
    false,
  );
}

export function approvePayroll(ctx: AppContext, input: unknown) {
  return perform(ctx, "approve", (pending) => {
    const value = parse(
      z.object({
        documentId: id,
        expectedVersion: z.string(),
        fingerprint: z.string().length(64),
        reviewed: z.literal(true),
      }),
      input,
    );
    const existing = doc(ctx, value.documentId);
    if (existing.accrualRecordId) {
      if (existing.approvalFingerprint !== value.fingerprint)
        return refuse("This approval differs from the issued document.");
      return existing;
    }
    version(existing.version, value.expectedVersion);
    const result = approval(ctx, existing.id);
    if (result.fingerprint !== value.fingerprint)
      return refuse(
        "Payroll inputs or settings changed. Preview and review again.",
      );
    const snapshot = {
      ...result.snapshot,
      reference: `PAYROLL/${nextNumber(ctx.db, "payroll", existing.draft.accountingDate)}`,
    };
    const salary = snapshot.mappings.find((m) => m.kind === "salary")!;
    const baseMinor = minor(snapshot.draft.gross);
    const expenses = new Map<number, number>();
    if (baseMinor) expenses.set(salary.expenseAccountId!, baseMinor);
    for (const item of snapshot.components) {
      if (!item.amountMinor || item.type === "deduction") continue;
      const accountId = item.expenseAccountId!;
      expenses.set(
        accountId,
        safe((expenses.get(accountId) ?? 0) + item.amountMinor),
      );
    }
    const movements = [
      ...[...expenses].map(([accountId, amountMinor]) => ({
        accountId,
        amountMinor,
      })),
      ...snapshot.mappings.map((mapping) => ({
        accountId: mapping.liabilityAccountId,
        amountMinor: -mapping.amountMinor,
      })),
    ];
    const record = must(
      createRecord(
        ctx.db,
        actor(ctx),
        {
          kind: "journal",
          date: snapshot.draft.accountingDate,
          description: "Payroll accrual",
          reference: snapshot.reference,
          amount: Number(formatMinor(snapshot.employerCostMinor)),
          currency: "MYR",
          exchangeRate: 1,
          movements,
        },
        pending,
      ),
    );
    ctx.db
      .update(payrollDocuments)
      .set({
        snapshot,
        reference: snapshot.reference,
        accrualRecordId: record.id,
        approvalFingerprint: value.fingerprint,
        approvedBy: actor(ctx),
        approvedAt: new Date().toISOString(),
        revision: existing.revision + 1,
      })
      .where(eq(payrollDocuments.id, existing.id))
      .run();
    for (const mapping of snapshot.mappings) {
      const movement = record.movements.find(
        (m) => m.accountId === mapping.liabilityAccountId && m.amountMinor < 0,
      )!;
      ctx.db
        .insert(payrollObligations)
        .values({
          documentId: existing.id,
          movementId: movement.id,
          accountId: mapping.liabilityAccountId,
          kind: mapping.kind,
          payeeContactId:
            mapping.kind === "salary"
              ? existing.workerId
              : mapping.payeeContactId!,
        })
        .run();
    }
    history(ctx, "approve", existing.id, record.id);
    return doc(ctx, existing.id);
  });
}

const paymentSchema = z.object({
  operationKey: z.string().trim().min(8).max(100),
  date: z.iso.date(),
  bankAccountId: id,
  payeeContactId: id,
  reference: z.string().trim().min(1).max(100),
  allocations: z
    .array(z.object({ obligationId: id, amount: z.string().max(30) }))
    .min(1)
    .max(100),
  confirmDuplicate: z.boolean().default(false),
});
export function recordPayrollPayment(ctx: AppContext, input: unknown) {
  return perform(ctx, "pay", (pending) => {
    const value = parse(paymentSchema, input);
    const canonical = {
      ...value,
      allocations: value.allocations
        .map((a) => ({
          obligationId: a.obligationId,
          amountMinor: minor(a.amount),
        }))
        .sort((a, b) => a.obligationId - b.obligationId),
    };
    const fingerprint = hash(canonical);
    const prior = ctx.db
      .select()
      .from(payrollPaymentRecords)
      .where(eq(payrollPaymentRecords.operationKey, value.operationKey))
      .get();
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        return refuse(
          "This payment key was already used with different inputs.",
        );
      return { recordId: prior.recordId };
    }
    const bank = activeAccount(ctx, value.bankAccountId, AccountType.Asset);
    if (bank.subType !== AccountSubType.Bank)
      return refuse("Choose the bank account that actually sent the transfer.");
    const existingIds = new Set<number>();
    const allocations = canonical.allocations.map((allocation) => {
      if (existingIds.has(allocation.obligationId) || !allocation.amountMinor)
        return refuse("Use each obligation once with a positive amount.");
      existingIds.add(allocation.obligationId);
      const obligation = ctx.db
        .select()
        .from(payrollObligations)
        .where(eq(payrollObligations.id, allocation.obligationId))
        .get();
      if (!obligation || obligation.payeeContactId !== value.payeeContactId)
        return refuse("The obligations must belong to the selected payee.");
      const document = doc(ctx, obligation.documentId);
      if (
        document.voided ||
        !document.accrualRecordId ||
        value.date < document.draft.accountingDate
      )
        return refuse(
          "Pay an approved, active obligation on or after its accounting date. Earlier transfers require accountant review.",
        );
      const frozen = document.snapshot!.mappings.find(
        (m) => m.kind === obligation.kind,
      )!;
      const movement = ctx.db
        .select()
        .from(ledgerMovements)
        .where(eq(ledgerMovements.id, obligation.movementId))
        .get();
      if (
        !movement ||
        movement.recordId !== document.accrualRecordId ||
        movement.accountId !== obligation.accountId ||
        frozen.liabilityAccountId !== obligation.accountId ||
        movement.amountMinor >= 0
      )
        return refuse("Payroll obligation provenance is invalid.");
      const current = document.obligations.find((o) => o.id === obligation.id)!;
      if (allocation.amountMinor > current.outstandingMinor)
        return refuse("The payment exceeds the remaining payroll obligation.");
      return { ...allocation, obligation };
    });
    const total = safe(
      allocations.reduce((sum, a) => safe(sum + a.amountMinor), 0),
    );
    const duplicates = ctx.db
      .select({ id: ledgerRecords.id })
      .from(payrollPaymentRecords)
      .innerJoin(
        ledgerRecords,
        eq(ledgerRecords.id, payrollPaymentRecords.recordId),
      )
      .innerJoin(
        ledgerMovements,
        eq(ledgerMovements.recordId, ledgerRecords.id),
      )
      .where(
        and(
          eq(ledgerRecords.date, value.date),
          eq(ledgerMovements.accountId, bank.id),
          eq(ledgerMovements.amountMinor, -total),
        ),
      )
      .all();
    if (duplicates.length && !value.confirmDuplicate)
      return refuse(
        "A payroll transfer with the same date, bank and amount is already recorded. Check it, then explicitly confirm if this is a different actual transfer.",
      );
    const grouped = new Map<number, number>();
    for (const a of allocations)
      grouped.set(
        a.obligation.accountId,
        safe((grouped.get(a.obligation.accountId) ?? 0) + a.amountMinor),
      );
    const movements = [...grouped].map(([accountId, amountMinor]) => ({
      accountId,
      amountMinor,
    }));
    movements.push({ accountId: bank.id, amountMinor: -total });
    if (toMinor(Number(formatMinor(total)), 1) !== total)
      return refuse(
        "The transfer exceeds the supported exact display amount range.",
      );
    // Keep bank-provided/private references in Payroll, never generic searchable narration.
    const record = must(
      createRecord(
        ctx.db,
        actor(ctx),
        {
          kind: "journal",
          date: value.date,
          description: "Payroll payment",
          reference: `PAYMENT/${randomUUID()}`,
          amount: Number(formatMinor(total)),
          currency: "MYR",
          exchangeRate: 1,
          movements,
        },
        pending,
      ),
    );
    ctx.db
      .insert(payrollPaymentRecords)
      .values({
        recordId: record.id,
        payeeContactId: value.payeeContactId,
        operationKey: value.operationKey,
        fingerprint,
      })
      .run();
    for (const [accountId] of grouped) {
      const paymentMovement = record.movements.find(
        (m) => m.accountId === accountId,
      )!;
      must(
        createSettlements(
          ctx.db,
          actor(ctx),
          paymentMovement.id,
          allocations
            .filter((a) => a.obligation.accountId === accountId)
            .map((a) => ({
              owedMovementId: a.obligation.movementId,
              amountMinor: a.amountMinor,
            })),
          pending,
        ),
      );
    }
    for (const documentId of new Set(
      allocations.map((a) => a.obligation.documentId),
    ))
      history(ctx, "payment", documentId, record.id, value.reference);
    return { recordId: record.id };
  });
}

export function voidPayroll(ctx: AppContext, input: unknown) {
  return perform(ctx, "correct", (pending) => {
    const value = parse(
      z.object({
        documentId: id,
        expectedVersion: z.string(),
        reason: z.string().trim().min(10).max(1000),
      }),
      input,
    );
    const document = doc(ctx, value.documentId);
    version(document.version, value.expectedVersion);
    if (!document.accrualRecordId || document.voided)
      return refuse("Choose an approved, unpaid payroll document.");
    const statutory = document.snapshot?.statutory;
    if (
      statutory &&
      issuedPayrollForYear(
        ctx,
        document.workerId,
        statutory.month.slice(0, 4),
      ).some((row) => {
        const later = row.snapshot?.statutory;
        return (
          later &&
          later.fromMonth <= statutory.month &&
          later.month > statutory.month
        );
      })
    )
      return refuse(
        "A later payroll used this document for PCB. Correct the later payroll first.",
      );
    if (document.obligations.some((o) => o.amountMinor !== o.outstandingMinor))
      return refuse(
        "A payroll with payments cannot be voided. Use the reviewed correction workflow.",
      );
    must(
      voidRecordInTransaction(
        ctx.db,
        document.accrualRecordId,
        actor(ctx),
        "Payroll correction",
        pending,
      ),
    );
    history(ctx, "void", document.id, document.accrualRecordId, value.reason);
    ctx.db
      .update(payrollDocuments)
      .set({ revision: document.revision + 1 })
      .where(eq(payrollDocuments.id, document.id))
      .run();
    return doc(ctx, document.id);
  });
}

export function reversePayrollPayment(ctx: AppContext, input: unknown) {
  return perform(ctx, "correct", (pending) => {
    const value = parse(
      z.object({ recordId: id, reason: z.string().trim().min(10).max(1000) }),
      input,
    );
    const owned = ctx.db
      .select()
      .from(payrollPaymentRecords)
      .where(eq(payrollPaymentRecords.recordId, value.recordId))
      .get();
    if (!owned) return refuse("Choose a payroll payment recording.");
    const record = getRecord(ctx.db, value.recordId)!;
    if (record.voidedByRecordId) return { recordId: record.id };
    // Check the bank-match lock before changing any allocations.
    if (lockStateFor(ctx.db, record.id).reconciled)
      return refuse(
        "Unmatch the erroneous bank match before correcting this payment recording. Actual transfers need the accountant correction workflow.",
      );
    assertDatesOpen(ctx.db, [record.date]);
    const allocations = payrollActivePaymentAllocations(ctx.db, record.id);
    for (const row of allocations)
      reverseSettlement(
        ctx.db,
        row.settlement.id,
        actor(ctx),
        "Payroll payment recording correction",
      );
    must(
      voidRecordInTransaction(
        ctx.db,
        record.id,
        actor(ctx),
        "Payroll payment recording correction",
        pending,
      ),
    );
    const documents = ctx.db
      .select()
      .from(payrollObligations)
      .where(
        inArray(
          payrollObligations.movementId,
          allocations.map((a) => a.settlement.owedMovementId),
        ),
      )
      .all();
    for (const documentId of new Set(documents.map((d) => d.documentId)))
      history(ctx, "reverse_payment", documentId, record.id, value.reason);
    return { recordId: record.id };
  });
}
