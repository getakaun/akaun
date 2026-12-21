// Separate process/connection for the payroll capacity race test. No DB client.
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { isAbsolute, relative } from "node:path";
import { tmpdir } from "node:os";
import * as schema from "../../db/schema.js";
import type { LedgerDb } from "../../ledger/types.js";
import { localsFor } from "../../permissions/test-locals.js";
import { recordPayrollPayment } from "../payroll.js";

const path = process.argv[2];
const rel = relative(tmpdir(), path);
if (!rel || rel.startsWith("..") || isAbsolute(rel))
  throw new Error("Only a disposable temporary book is allowed.");
const raw = new Database(path);
raw.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
const db = drizzle(raw, { schema }) as LedgerDb;
await Bun.stdin.text();
try {
  const result = recordPayrollPayment(
    { db, locals: localsFor([], { superuser: true }) },
    JSON.parse(process.argv[3]),
  );
  process.stdout.write(JSON.stringify(result));
} finally {
  raw.close();
}
