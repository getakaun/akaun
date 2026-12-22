import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema.js";
import type { LedgerDb } from "../ledger/types.js";
import { applyMigrationRange } from "./auto-upgrade.js";
import { createAccount } from "../services/accounts.js";
import { createRecord } from "../services/ledger.js";
import { AccountType, AccountSubType } from "$lib/enums.js";
import { resultValue } from "../application/__fixtures__/release-book.js";
import { integrityInputs } from "../queries/ledger.js";
import { checkIntegrity } from "../ledger/integrity.js";

describe("payroll additive migrations", () => {
  it("preserves existing journals, movements and grants through the configurable item migration", () => {
    const raw = new Database(":memory:");
    try {
      const migrations = readMigrationFiles({ migrationsFolder: "drizzle" });
      const target = migrations.findIndex((m) =>
        m.sql.some((s) => s.includes("CREATE TABLE `payroll_controls`")),
      );
      const itemsMigration = migrations.findIndex((m) =>
        m.sql.some((s) => s.includes("CREATE TABLE `payroll_items`")),
      );
      expect(target).toBeGreaterThan(0);
      expect(itemsMigration).toBeGreaterThan(target);
      applyMigrationRange(raw, 0, target - 1);
      const db = drizzle(raw, { schema }) as LedgerDb;
      db.insert(schema.users)
        .values({
          id: 1,
          username: "Fixture user",
          email: "fixture@test",
          passwordHash: "fixture",
        })
        .run();
      const bank = resultValue(
        createAccount(db, 1, {
          name: "Existing bank",
          type: AccountType.Asset,
          subType: AccountSubType.Bank,
        }),
      ).id;
      const cost = resultValue(
        createAccount(db, 1, {
          name: "Existing expense",
          type: AccountType.Expense,
        }),
      ).id;
      resultValue(
        createRecord(db, 1, {
          kind: "journal",
          date: "2026-11-01",
          description: "Existing posting",
          currency: "MYR",
          exchangeRate: 1,
          amount: 12.34,
          movements: [
            { accountId: cost, amountMinor: 1234 },
            { accountId: bank, amountMinor: -1234 },
          ],
        }),
      );
      db.insert(schema.userGrants)
        .values({ userId: 1, permission: "records.read" })
        .run();
      const records = db.select().from(schema.ledgerRecords).all();
      const movements = db.select().from(schema.ledgerMovements).all();
      const grants = db.select().from(schema.userGrants).all();
      applyMigrationRange(raw, target, itemsMigration);
      expect(db.select().from(schema.ledgerRecords).all()).toEqual(records);
      expect(db.select().from(schema.ledgerMovements).all()).toEqual(movements);
      expect(db.select().from(schema.userGrants).all()).toEqual(grants);
      expect(db.select().from(schema.payrollMappings).all()).toEqual([]);
      expect(db.select().from(schema.payrollItems).all()).toEqual([]);
      expect(db.select().from(schema.payrollDocuments).all()).toEqual([]);
      expect(raw.query("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(checkIntegrity(integrityInputs(db)).ok).toBe(true);
      applyMigrationRange(raw, target, itemsMigration);
      expect(db.select().from(schema.ledgerMovements).all()).toEqual(movements);
    } finally {
      raw.close();
    }
  });
});
