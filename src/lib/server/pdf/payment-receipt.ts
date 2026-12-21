import { DEFAULT_LAYOUT_KEY } from "$lib/pdf/layout-catalog.js";
import type { PaymentReceiptSnapshot } from "$lib/sales/payment-receipt.js";
import { STORAGE_PATH } from "$lib/server/env.js";
import { getLayout } from "./layouts/index.js";
import { resolveLetterhead } from "./sales-pdf.js";

export function renderPaymentReceipt(
  number: string,
  issueDate: string,
  data: PaymentReceiptSnapshot,
  voided: boolean,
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
          STORAGE_PATH,
        ),
      },
      document: {
        issueDate,
        currency: data.currency,
        reference: data.reference,
        contactName: data.customerName,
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
