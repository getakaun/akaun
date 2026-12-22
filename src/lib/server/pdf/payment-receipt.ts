import { DEFAULT_LAYOUT_KEY } from "$lib/pdf/layout-catalog.js";
import type { PaymentReceiptSnapshot } from "$lib/sales/payment-receipt.js";
import { STORAGE_PATH } from "$lib/server/env.js";
import { getPaymentReceipt } from "../application/payment-receipts.js";
import type { LedgerDb } from "../ledger/types.js";
import { getRecord } from "../queries/ledger.js";
import { getLayout } from "./layouts/index.js";
import { resolveLetterhead } from "./sales-pdf.js";

export function renderPaymentReceipt(
  number: string,
  issueDate: string,
  data: PaymentReceiptSnapshot,
  voided: boolean,
  storageRoot = STORAGE_PATH,
): Promise<Buffer> {
  const render = getLayout(data.layoutKey ?? DEFAULT_LAYOUT_KEY);
  const amount = data.amountMinor / 100;
  return render(
    {
      docTypeLabel: "PAYMENT RECEIPT",
      statusStamp: voided ? "VOID" : null,
      settings: {
        companyName: data.companyName,
        companyAddress: data.companyAddress,
        companyRegistrationNo: data.companyRegistrationNo,
        letterheadPath: resolveLetterhead(
          "letterhead",
          data.letterheadPath ?? null,
          storageRoot,
        ),
      },
      document: {
        issueDate,
        currency: data.currency,
        reference: data.reference,
        contactName: data.customerName,
        contactAddress: data.customerAddress ?? null,
        contactRegistrationNo: data.customerRegistrationNo ?? null,
        contactPhone: data.customerPhone ?? null,
        notes: data.purpose,
        lines: [],
        subtotal: amount,
        total: amount,
        receipt: {
          number,
          paymentDate: data.paymentDate,
          method: data.method,
          quotationNumber: data.quoteNumber,
          invoiceNumbers: data.invoiceNumbers,
        },
      },
    },
    { color: data.color },
    `Payment receipt ${number}`,
  );
}

export async function issuedPaymentReceiptPdf(
  db: LedgerDb,
  recordId: number,
  storageRoot = STORAGE_PATH,
) {
  const receipt = getPaymentReceipt(db, recordId);
  const record = receipt && getRecord(db, recordId);
  if (!receipt || !record) return null;
  const pdf = await renderPaymentReceipt(
    receipt.receiptNumber,
    receipt.issueDate,
    receipt.snapshot,
    record.voidedByRecordId !== null,
    storageRoot,
  );
  const filename = `${receipt.receiptNumber.replace(/[^a-zA-Z0-9_.-]/g, "_")}.pdf`;
  return { pdf, filename };
}

export function receiptPdfResponse(
  {
    pdf,
    filename,
  }: NonNullable<Awaited<ReturnType<typeof issuedPaymentReceiptPdf>>>,
  download: boolean,
) {
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
