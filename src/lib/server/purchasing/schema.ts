import { z } from "zod";
import { CURRENCIES } from "$lib/currency.js";
import {
  purchaseEvidenceKinds,
  purchaseLineMinor,
  quantityScale,
  shipmentChargeKinds,
} from "$lib/purchase-orders.js";
import { isValidDate } from "../date.js";
import { parseMinor } from "../ledger/money.js";

const date = z.string().refine(isValidDate, "Enter a valid date.");
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const key = z.uuid();
export const reason = z.string().trim().min(1, "Enter a reason.").max(1000);
const optional = (max: number) => z.string().trim().max(max);

function decimal(scale: number, min: number) {
  return z
    .string()
    .trim()
    .max(24)
    .refine((value) => {
      const parsed = parseMinor(value, scale);
      return (
        parsed.ok && parsed.minor >= min && parsed.minor <= 100_000_000_000
      );
    }, `Enter a valid amount with up to ${scale} decimal places.`);
}

const quantity = decimal(quantityScale, 0).transform((value) =>
  units(value, quantityScale),
);
const unitPrice = decimal(4, 0);

export function units(value: string | number, scale: number) {
  const parsed = parseMinor(value, scale);
  if (!parsed.ok) throw new RangeError(parsed.message);
  return parsed.minor;
}

export function lineTotal(
  quantity: number,
  unitPrice: string,
  currencyScale: number,
) {
  return purchaseLineMinor(quantity, units(unitPrice, 4), currencyScale);
}

function uniqueKeys(lines: { key: string }[]) {
  return new Set(lines.map((line) => line.key)).size === lines.length;
}

export const draftSchema = z
  .object({
    supplierId: id,
    issueDate: date,
    deliveryDate: z.union([z.literal(""), date]),
    currency: z.enum(CURRENCIES.map((c) => c.code)),
    reference: optional(150),
    shipTo: optional(500),
    incoterm: optional(120),
    terms: optional(1200),
    notes: optional(1200),
    lines: z
      .array(
        z.object({
          key,
          sku: optional(80),
          description: z
            .string()
            .trim()
            .min(1, "Enter an item description.")
            .max(300),
          unit: z.string().trim().min(1, "Enter a unit of measure.").max(30),
          quantity: decimal(quantityScale, 1),
          unitPrice,
        }),
      )
      .min(1)
      .max(100)
      .refine(uniqueKeys),
  })
  .refine(
    (v) => !v.deliveryDate || v.deliveryDate >= v.issueDate,
    "Delivery cannot be before the issue date.",
  );

export const evidenceSchema = z.object({
  kind: z.enum(purchaseEvidenceKinds),
  shipment: optional(120),
});

export const purchaseActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    draft: draftSchema,
    reason: optional(1000),
  }),
  z.object({ action: z.literal("discard-amendment") }),
  z.object({ action: z.literal("issue") }),
  z.object({ action: z.literal("send") }),
  z.object({ action: z.enum(["close", "cancel"]), reason }),
  z.object({
    action: z.literal("receive"),
    date,
    shipment: optional(120),
    notes: optional(1000),
    lines: z
      .array(
        z.object({
          key,
          accepted: quantity,
          rejected: quantity,
          lot: optional(120),
        }),
      )
      .min(1)
      .max(100)
      .refine(uniqueKeys)
      .refine(
        (lines) => lines.every((line) => line.accepted + line.rejected > 0),
        "Enter a quantity for every receipt line.",
      ),
  }),
  z.object({ action: z.literal("reverse-receipt"), receiptId: id, reason }),
  z.object({
    action: z.literal("link-bill"),
    recordId: id,
    invoiceNumber: z
      .string()
      .trim()
      .min(1, "Enter the supplier invoice number.")
      .max(150),
    lines: z
      .array(
        z.object({ key, quantity: quantity.refine((v) => v > 0), unitPrice }),
      )
      .min(1)
      .max(100)
      .refine(uniqueKeys),
  }),
  z.object({ action: z.literal("unlink-bill"), linkId: id, reason }),
  z.object({ action: z.literal("clear-bill"), linkId: id, reason }),
  z.object({
    action: z.literal("link-charge"),
    recordId: id,
    kind: z.enum(shipmentChargeKinds),
    shipment: z
      .string()
      .trim()
      .min(1, "Enter the shipment reference.")
      .max(120),
  }),
  z.object({ action: z.literal("unlink-charge"), linkId: id, reason }),
]);

export type PurchaseAction = z.output<typeof purchaseActionSchema>;
