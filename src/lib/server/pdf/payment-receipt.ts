import PDFDocument from "pdfkit";
import type { PaymentReceiptSnapshot } from "$lib/sales/payment-receipt.js";
import { cleanText, fmtDate, fmtMoney } from "./layout.js";
import { registerPdfFonts } from "./fonts.js";

export function renderPaymentReceipt(
  number: string,
  issueDate: string,
  data: PaymentReceiptSnapshot,
  voided: boolean,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: "A4",
      margin: 52,
      info: {
        Title: `Payment receipt ${number}`,
        CreationDate: new Date(`${issueDate}T00:00:00Z`),
      },
    });
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
    const fonts = registerPdfFonts(document);
    document
      .font(fonts.bold)
      .fillColor(data.color)
      .fontSize(23)
      .text(voided ? "PAYMENT RECEIPT · VOID" : "PAYMENT RECEIPT");
    document
      .font(fonts.bold)
      .fillColor("#111827")
      .fontSize(12)
      .text(cleanText(number));
    document.moveDown(1.5).fontSize(14).text(cleanText(data.companyName));
    document.font(fonts.regular).fontSize(10);
    if (data.companyAddress) document.text(cleanText(data.companyAddress));
    if (data.companyRegistrationNo)
      document.text(cleanText(data.companyRegistrationNo));
    document.moveDown(1.5);

    const row = (label: string, value: string) => {
      document.font(fonts.bold).fontSize(9).fillColor("#475569").text(label);
      document
        .font(fonts.regular)
        .fontSize(11)
        .fillColor("#111827")
        .text(cleanText(value));
      document.moveDown(0.65);
    };
    row("Customer", data.customerName);
    row("Amount received", fmtMoney(data.amountMinor / 100, data.currency));
    row("Payment date", fmtDate(data.paymentDate));
    row("Issue date", fmtDate(issueDate));
    row("Payment method", data.method);
    row("Reference", data.reference);
    row("Purpose", data.purpose);
    if (data.quoteNumber) row("Quotation", data.quoteNumber);
    if (data.invoiceNumbers.length)
      row("Invoices at issue", data.invoiceNumbers.join(", "));
    document.end();
  });
}
