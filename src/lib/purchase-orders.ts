import { parseMinor } from "./money-input.js";

export type PurchaseOrderStatus = "draft" | "issued" | "closed" | "cancelled";

export type PurchaseLine = {
  key: string;
  sku: string;
  description: string;
  unit: string;
  quantity: string;
  unitPrice: string;
};

export type PurchaseDraft = {
  supplierId: number;
  issueDate: string;
  deliveryDate: string;
  currency: string;
  reference: string;
  shipTo: string;
  incoterm: string;
  terms: string;
  notes: string;
  lines: PurchaseLine[];
};

export type PurchaseDocument = PurchaseDraft & {
  supplierName: string;
  supplierAddress: string | null;
  supplierRegistration: string | null;
  supplierPhone: string | null;
  totalMinor: number;
};

export type ReceivingLine = {
  key: string;
  accepted: number;
  rejected: number;
  lot: string;
};

export type BilledLine = {
  key: string;
  quantity: number;
  unitPrice: string;
  expectedPrice: string;
};

export const quantityScale = 3;

export const purchaseEvidenceKinds = [
  "Supplier acknowledgment",
  "Pro forma invoice",
  "Commercial invoice",
  "Packing list",
  "Transport document",
  "Customs document",
  "Broker invoice",
  "Remittance evidence",
  "Other",
] as const;

export const purchaseStatusLabels: Record<PurchaseOrderStatus, string> = {
  draft: "Draft",
  issued: "Issued",
  closed: "Closed",
  cancelled: "Cancelled",
};

export const shipmentChargeKinds = [
  "Freight",
  "Insurance",
  "Duty",
  "Brokerage",
  "Other",
] as const;

export function purchaseLineMinor(
  quantity: number,
  price: number,
  currencyScale: number,
) {
  const product = BigInt(quantity) * BigInt(price);
  const divisor = 10n ** BigInt(quantityScale + 4 - currencyScale);
  return Number((product + divisor / 2n) / divisor);
}

export function previewPurchaseLine(
  line: PurchaseLine,
  currencyScale: number,
): number | null {
  const quantity = parseMinor(line.quantity, quantityScale);
  const price = parseMinor(line.unitPrice, 4);
  if (!quantity.ok || !price.ok || quantity.minor <= 0 || price.minor < 0)
    return null;
  const amount = purchaseLineMinor(quantity.minor, price.minor, currencyScale);
  return Number.isSafeInteger(amount) ? amount : null;
}
