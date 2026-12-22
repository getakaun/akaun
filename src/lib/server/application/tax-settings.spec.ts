import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, afterEach, describe, it, expect } from "vitest";
import * as schema from "../db/schema.js";
import type { LedgerDb } from "../ledger/types.js";
import { localsFor } from "../permissions/test-locals.js";
import { readTaxSettings } from "./tax-settings.js";
import { setSetting, SETTING_KEYS } from "../settings.js";

let raw: Database;
let db: LedgerDb;
const ctx = (permissions = ["tax.read"]) => ({
  db,
  locals: localsFor(permissions),
});
beforeEach(() => {
  raw = new Database(":memory:");
  db = drizzle(raw, { schema }) as LedgerDb;
  migrate(db, { migrationsFolder: "drizzle" });
});
afterEach(() => raw.close());

describe("tax settings", () => {
  it("requires tax read, independently of general settings permission", () => {
    expect(readTaxSettings(ctx([])).ok).toBe(false);
    expect(readTaxSettings(ctx(["settings.read"])).ok).toBe(false);
    expect(readTaxSettings(ctx()).ok).toBe(true);
  });
  it("reads the business country set in General settings", () => {
    expect(readTaxSettings(ctx())).toEqual({
      ok: true,
      value: { country: null },
    });
    setSetting(db, SETTING_KEYS.companyCountry, "MY");
    expect(readTaxSettings(ctx())).toEqual({
      ok: true,
      value: { country: "MY" },
    });
    // An emptied setting reads as unset, not as an empty code.
    setSetting(db, SETTING_KEYS.companyCountry, "");
    expect(readTaxSettings(ctx())).toEqual({
      ok: true,
      value: { country: null },
    });
  });
});
