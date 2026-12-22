import type { LayoutKey } from "$lib/pdf/layout-catalog.js";

export type PaymentReceiptSnapshot = {
  version: 1;
  companyName: string;
  companyAddress: string;
  companyRegistrationNo: string;
  color: string;
  layoutKey?: LayoutKey;
  letterheadPath?: string;
  customerName: string;
  /** Optional: receipts issued before these were added only carry the name. */
  customerAddress?: string | null;
  customerRegistrationNo?: string | null;
  customerPhone?: string | null;
  paymentDate: string;
  currency: string;
  amountMinor: number;
  method: string;
  reference: string;
  purpose: string;
  quoteNumber: string | null;
  invoiceNumbers: string[];
};
