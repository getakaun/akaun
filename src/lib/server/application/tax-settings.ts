import { getCompanyCountry } from "../settings.js";
import { requirePermissions, type AppContext } from "./context.js";
import { ok } from "./result.js";

/**
 * Tax follows the business country, set once in Settings → General. New asset
 * tax worksheets default to it; a retained worksheet keeps its own jurisdiction.
 * Nothing here writes it: the General settings save is the one writer.
 */
export function readTaxSettings(ctx: AppContext) {
  const denied = requirePermissions(ctx, ["tax.read"]);
  if (denied) return denied;
  return ok({ country: getCompanyCountry(ctx.db) });
}
