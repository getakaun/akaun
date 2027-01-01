import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { readTaxSettings } from "$lib/server/application/tax-settings.js";
import { toResponse } from "$lib/server/application/http.js";

// Read-only: the business country is changed in Settings → General.
export const GET: RequestHandler = ({ locals }) =>
  toResponse(readTaxSettings({ db, locals }));
