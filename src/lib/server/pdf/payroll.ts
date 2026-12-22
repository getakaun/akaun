import PDFDocument from "pdfkit";
import { registerPdfFonts } from "./fonts.js";
import { formatMinor } from "../ledger/money.js";
import { PAYROLL_LABELS } from "$lib/payroll.js";
import type { payrollDocument } from "../queries/payroll.js";
import { readPayroll } from "../application/payroll.js";
import type { AppContext } from "../application/context.js";

export async function payrollPdfResponse(
  ctx: AppContext,
  documentId: number,
): Promise<Response> {
  const result = readPayroll(ctx, documentId);
  const headers = { "Cache-Control": "private, no-store" };
  if (!result.ok)
    return new Response(result.reason, {
      status:
        result.code === "FORBIDDEN"
          ? 403
          : result.code === "NOT_FOUND"
            ? 404
            : 400,
      headers,
    });
  const document = result.value[0];
  if (!document?.snapshot)
    return new Response("Approve the payroll before downloading its payslip.", {
      status: 409,
      headers,
    });
  const buffer = await payrollPdf(document);
  return new Response(new Uint8Array(buffer), {
    headers: {
      ...headers,
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="payslip-${document.id}.pdf"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Issued particulars are frozen; payment history is a separately labelled view. */
export function payrollPdf(
  document: NonNullable<ReturnType<typeof payrollDocument>>,
): Promise<Buffer> {
  const snapshot = document.snapshot;
  if (!snapshot)
    throw new Error("Only approved payroll has an issued payslip.");
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({
      size: "A4",
      margin: 48,
      info: { Title: snapshot.reference },
    });
    const chunks: Buffer[] = [];
    pdf.on("data", (chunk: Buffer) => chunks.push(chunk));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    const fonts = registerPdfFonts(pdf);
    const text = (value: string) => {
      pdf.font(fonts.regular).fontSize(10).text(value);
      pdf.moveDown(0.4);
    };
    pdf
      .font(fonts.bold)
      .fontSize(20)
      .text(document.voided ? "VOIDED PAYSLIP" : "PAYSLIP");
    pdf.moveDown();
    text(snapshot.reference);
    text(`Employer: ${snapshot.employer.name}`);
    if (snapshot.employer.registrationNo)
      text(`Registration: ${snapshot.employer.registrationNo}`);
    if (snapshot.employer.address) text(snapshot.employer.address);
    pdf.moveDown();
    text(`Worker: ${snapshot.worker.name}`);
    if (snapshot.worker.registrationNo)
      text(`Worker reference: ${snapshot.worker.registrationNo}`);
    if (snapshot.worker.address) text(snapshot.worker.address);
    text(
      `Pay period: ${snapshot.draft.periodStart} to ${snapshot.draft.periodEnd}`,
    );
    text(`Accounting date: ${snapshot.draft.accountingDate}`);
    text(`Approved: ${document.approvedAt}`);
    if (snapshot.draft.particulars) text(snapshot.draft.particulars);
    pdf.moveDown();
    text(`Gross wages: MYR ${formatMinor(snapshot.grossMinor)}`);
    for (const component of snapshot.components) {
      if (component.employeeMinor)
        text(
          `${PAYROLL_LABELS[component.kind]} employee deduction: MYR ${formatMinor(component.employeeMinor)}`,
        );
      if (component.employerMinor)
        text(
          `${PAYROLL_LABELS[component.kind]} employer contribution: MYR ${formatMinor(component.employerMinor)}`,
        );
    }
    text(`Net wages: MYR ${formatMinor(snapshot.netMinor)}`);
    text(`Employer cost: MYR ${formatMinor(snapshot.employerCostMinor)}`);
    pdf.moveDown();
    const salary = document.obligations.find((o) => o.kind === "salary");
    const salaryState = document.voided
      ? "Voided"
      : salary?.outstandingMinor === 0
        ? "Paid"
        : salary && salary.outstandingMinor < salary.amountMinor
          ? "Part paid"
          : "Unpaid";
    text(`Current payment view: ${salaryState}`);
    text(
      `Wages outstanding: MYR ${formatMinor(salary?.outstandingMinor ?? 0)}`,
    );
    for (const payment of document.payments.filter(
      (p) => !p.reversedAt && p.owedMovementId === salary?.movementId,
    ))
      text(
        `Wage payment recorded ${payment.date}: MYR ${formatMinor(payment.amountMinor)}`,
      );
    text(
      "Payment history reflects recorded transfers; approved wage particulars above remain unchanged.",
    );
    pdf.end();
  });
}
