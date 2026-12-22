import { Database } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import { applyMigrationRange } from "./auto-upgrade.js";

const MALAYSIA_ITEMS = [
  ["my-epf-employee", "EPF employee", "employee_deduction"],
  ["my-epf-employer", "EPF employer", "employer_contribution"],
  ["my-socso-employee", "SOCSO employee", "employee_deduction"],
  ["my-socso-employer", "SOCSO employer", "employer_contribution"],
  ["my-eis-employee", "EIS employee", "employee_deduction"],
  ["my-eis-employer", "EIS employer", "employer_contribution"],
  ["my-pcb", "PCB", "employee_deduction"],
] as const;

function migrationIndex(): number {
  const migrations = readMigrationFiles({ migrationsFolder: "drizzle" });
  return migrations.findIndex((m) =>
    m.sql.some((s) =>
      s.includes("DELETE FROM `settings` WHERE `key` = 'tax.jurisdiction'"),
    ),
  );
}

/** A book one migration short of 0058, seeded, then migrated through it. */
function migrate(seed: (raw: Database) => void): Database {
  const raw = new Database(":memory:");
  const target = migrationIndex();
  expect(target).toBeGreaterThan(0);
  applyMigrationRange(raw, 0, target - 1);
  raw.exec("PRAGMA foreign_keys = OFF");
  seed(raw);
  applyMigrationRange(raw, target, target);
  return raw;
}

function setting(raw: Database, key: string): string | null {
  const row = raw
    .query("SELECT value FROM settings WHERE key = ?")
    .get(key) as { value: string } | null;
  return row?.value ?? null;
}

function seedSetting(raw: Database, key: string, value: string) {
  raw.query("INSERT INTO settings(key, value) VALUES (?, ?)").run(key, value);
}

function seedMalaysiaItems(raw: Database, inactive: string | null = null) {
  const insert = raw.query(
    "INSERT INTO payroll_items(id, name, type, active) VALUES (?, ?, ?, ?)",
  );
  for (const [id, name, type] of MALAYSIA_ITEMS) {
    insert.run(id, name, type, id === inactive ? 0 : 1);
  }
}

function seedDraft(raw: Database, id: number, draft: unknown) {
  raw
    .query(
      "INSERT INTO payroll_documents(id, worker_id, period_start, period_end, draft, created_by) VALUES (?, 1, '2026-11-01', '2026-11-30', ?, 1)",
    )
    .run(id, JSON.stringify(draft));
}

describe("migration 0058: business country", () => {
  it("copies the tax jurisdiction into the business country and deletes the old key", () => {
    const raw = migrate((db) => seedSetting(db, "tax.jurisdiction", "GB"));
    try {
      expect(setting(raw, "company.country")).toBe("GB");
      expect(setting(raw, "tax.jurisdiction")).toBeNull();
    } finally {
      raw.close();
    }
  });

  it("sets Malaysia when no tax country is set and every Malaysian payroll item is active", () => {
    const raw = migrate((db) => {
      seedSetting(db, "tax.jurisdiction", "");
      seedMalaysiaItems(db);
    });
    try {
      expect(setting(raw, "company.country")).toBe("MY");
      expect(setting(raw, "tax.jurisdiction")).toBeNull();
    } finally {
      raw.close();
    }
  });

  it("sets no country when one Malaysian payroll item is inactive", () => {
    const raw = migrate((db) => seedMalaysiaItems(db, "my-pcb"));
    try {
      expect(setting(raw, "company.country")).toBeNull();
    } finally {
      raw.close();
    }
  });

  it("keeps the tax country when Malaysian payroll items are also active", () => {
    const raw = migrate((db) => {
      seedSetting(db, "tax.jurisdiction", "GB");
      seedMalaysiaItems(db);
    });
    try {
      expect(setting(raw, "company.country")).toBe("GB");
      expect(setting(raw, "tax.jurisdiction")).toBeNull();
    } finally {
      raw.close();
    }
  });

  it("renames a draft's malaysia field to statutory as a JSON object and leaves other drafts alone", () => {
    const withField = {
      lines: [{ itemId: "salary", amount: "3000.00" }],
      malaysia: {
        confirmed: true,
        opening: { gross: "1000.00", pcb: "10.00" },
      },
    };
    const without = { lines: [{ itemId: "salary", amount: "2500.00" }] };
    const raw = migrate((db) => {
      seedDraft(db, 1, withField);
      seedDraft(db, 2, without);
    });
    try {
      const renamed = raw
        .query(
          "SELECT draft, json_type(draft, '$.statutory') AS type, json_type(draft, '$.malaysia') AS old FROM payroll_documents WHERE id = 1",
        )
        .get() as { draft: string; type: string | null; old: string | null };
      expect(renamed.type).toBe("object");
      expect(renamed.old).toBeNull();
      expect(JSON.parse(renamed.draft)).toEqual({
        lines: withField.lines,
        statutory: withField.malaysia,
      });
      const untouched = raw
        .query("SELECT draft FROM payroll_documents WHERE id = 2")
        .get() as { draft: string };
      expect(JSON.parse(untouched.draft)).toEqual(without);
    } finally {
      raw.close();
    }
  });
});
