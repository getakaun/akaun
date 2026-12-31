import PDFDocument from "pdfkit";
import { registerPdfFonts } from "./fonts.js";
import { formatMinor } from "../ledger/money.js";
import { DEFAULT_PDF_THEME_COLOR } from "$lib/pdf/theme-presets.js";
import type { PayrollSnapshot } from "$lib/payroll.js";
import { C, cleanText, drawStatusStamp, fmtDate } from "./layout.js";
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

// Match the Classic document template's Letter page, margins and footer.
const MARGIN = 30;
const FOOTER = 70;
const CURRENCY = "MYR";
const wholeAmount = new Intl.NumberFormat("en-MY");

type AmountRow = [label: string, minor: number];

function amount(minor: number) {
  const [whole, fraction] = formatMinor(minor).split(".");
  return `${wholeAmount.format(Number(whole))}.${fraction}`;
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
      size: "LETTER",
      margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: FOOTER },
      bufferPages: true,
      info: { Title: `Payslip ${snapshot.reference}` },
    });
    const chunks: Buffer[] = [];
    pdf.on("data", (chunk: Buffer) => chunks.push(chunk));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);

    const fonts = registerPdfFonts(pdf);
    const width = pdf.page.width - 2 * MARGIN;
    const right = MARGIN + width;
    const bottom = pdf.page.height - FOOTER;
    const amountWidth = 108;
    const leftWidth = width * 0.4;
    const rightColumn = MARGIN + leftWidth + 16;
    const rightWidth = right - rightColumn;
    let y = MARGIN;

    function accentBar() {
      pdf
        .save()
        .rect(0, 0, pdf.page.width, 3)
        .fill(DEFAULT_PDF_THEME_COLOR)
        .restore();
    }
    accentBar();
    pdf.on("pageAdded", accentBar);

    function ensureSpace(height: number) {
      if (y + height <= bottom) return false;
      pdf.addPage();
      y = MARGIN;
      return true;
    }

    function rule(x: number, top: number, color: string = C.light) {
      pdf
        .moveTo(x, top)
        .lineTo(right, top)
        .lineWidth(1)
        .strokeColor(color)
        .stroke();
    }

    const { draft, employer, worker, reference } = snapshot;
    pdf
      .font(fonts.bold)
      .fontSize(18)
      .fillColor(C.dark)
      .text("Payslip", MARGIN, y, {
        width: leftWidth,
      });
    if (document.voided) {
      pdf
        .fontSize(9)
        .fillColor(C.red)
        .text("VOIDED", MARGIN, pdf.y + 3, {
          width: leftWidth,
        });
    }
    const titleBottom = pdf.y;
    pdf
      .fontSize(18)
      .fillColor(C.muted)
      .text(cleanText(employer.name), rightColumn, y, {
        width: rightWidth,
        align: "right",
      });
    y = Math.max(titleBottom, pdf.y, MARGIN + 32) + 12;

    const details = [
      ["Payslip number", reference],
      [
        "Pay period",
        `${fmtDate(draft.periodStart)} to ${fmtDate(draft.periodEnd)}`,
      ],
      ["Accounting date", fmtDate(draft.accountingDate)],
      ["Date approved", fmtDate(document.approvedAt?.slice(0, 10))],
    ];
    for (const [label, value] of details) {
      pdf
        .font(fonts.bold)
        .fontSize(9)
        .fillColor(C.dark)
        .text(label, MARGIN, y, {
          width: 100,
        });
      pdf
        .font(fonts.regular)
        .text(value, MARGIN + 100, y, { width: width - 100 });
      y = pdf.y + 3;
    }
    y += 14;

    function party(
      label: string,
      person: PayrollSnapshot["worker"],
      registrationLabel: string,
      x: number,
      top: number,
      columnWidth: number,
    ) {
      pdf
        .font(fonts.bold)
        .fontSize(9)
        .fillColor(C.dark)
        .text(label, x, top, { width: columnWidth });
      pdf
        .font(fonts.regular)
        .text(cleanText(person.name), x, pdf.y + 2, { width: columnWidth });
      pdf.fillColor(C.subtle);
      if (person.address)
        pdf.text(cleanText(person.address), x, pdf.y + 2, {
          width: columnWidth,
        });
      if (person.registrationNo) {
        pdf
          .fontSize(8)
          .text(
            `${registrationLabel}: ${cleanText(person.registrationNo)}`,
            x,
            pdf.y + 2,
            { width: columnWidth },
          );
      }
      return pdf.y;
    }

    pdf.font(fonts.regular).fontSize(9);
    // Long addresses flow in document order when the columns would cross a page.
    const partiesFit = (
      [
        [employer, leftWidth],
        [worker, rightWidth],
      ] as const
    ).every(([{ name, address, registrationNo }, columnWidth]) => {
      return (
        pdf.heightOfString(
          cleanText([name, address, registrationNo].join("\n")),
          {
            width: columnWidth,
          },
        ) +
          35 <=
        bottom - y
      );
    });
    const employerBottom = party(
      "Employer",
      employer,
      "Reg. No",
      MARGIN,
      y,
      partiesFit ? leftWidth : width,
    );
    if (partiesFit) {
      y = Math.max(
        employerBottom,
        party(
          "Employee",
          worker,
          "Worker reference",
          rightColumn,
          y,
          rightWidth,
        ),
      );
    } else {
      y = employerBottom + 10;
      ensureSpace(40);
      y = party("Employee", worker, "Worker reference", MARGIN, y, width);
    }
    y += 18;

    const labelWidth = width - amountWidth - 12;
    function rowHeight(label: string, bold = false) {
      return (
        pdf
          .font(bold ? fonts.bold : fonts.regular)
          .fontSize(9.5)
          .heightOfString(cleanText(label), { width: labelWidth }) + 4
      );
    }

    function amountRow([label, minor]: AmountRow, bold = false) {
      const height = rowHeight(label, bold);
      pdf
        .fillColor(C.dark)
        .text(cleanText(label), MARGIN, y, { width: labelWidth });
      pdf.text(amount(minor), right - amountWidth, y, {
        width: amountWidth,
        align: "right",
      });
      y += height;
    }

    function table(title: string, rows: AmountRow[], total: AmountRow) {
      function header() {
        pdf
          .font(fonts.bold)
          .fontSize(9)
          .fillColor(C.dark)
          .text(title, MARGIN, y, { width: labelWidth });
        pdf.fontSize(7.5).text(`Amount (${CURRENCY})`, right - amountWidth, y, {
          width: amountWidth,
          align: "right",
        });
        rule(MARGIN, y + 13, C.dark);
        y += 20;
      }
      const totalHeight = rowHeight(total[0], true) + 7;
      ensureSpace(
        20 +
          (rows.length ? rowHeight(rows[0][0]) : totalHeight) +
          (rows.length === 1 ? totalHeight : 0),
      );
      header();
      for (const [index, row] of rows.entries()) {
        const height =
          rowHeight(row[0]) + (index === rows.length - 1 ? totalHeight : 0);
        if (ensureSpace(height)) header();
        amountRow(row);
      }
      if (rows.length) {
        rule(MARGIN, y);
        y += 7;
      }
      amountRow(total, true);
      y += 10;
    }

    const items = snapshot.components.filter((item) => item.amountMinor !== 0);
    const rowsFor = (
      type: PayrollSnapshot["components"][number]["type"],
    ): AmountRow[] =>
      items
        .filter((item) => item.type === type)
        .map((item) => [item.name, item.amountMinor]);
    const earnings = rowsFor("earning");
    const baseWages =
      snapshot.grossMinor -
      earnings.reduce((total, [, minor]) => total + minor, 0);
    table(
      "Earnings",
      [["Base wages", baseWages], ...earnings],
      ["Gross wages", snapshot.grossMinor],
    );
    table("Deductions", rowsFor("deduction"), [
      "Total deductions",
      snapshot.grossMinor - snapshot.netMinor,
    ]);

    ensureSpace(44);
    const totalX = MARGIN + width / 2;
    rule(totalX, y, C.dark);
    y += 8;
    pdf
      .font(fonts.bold)
      .fontSize(12)
      .fillColor(C.dark)
      .text("Net pay", totalX, y, { width: 100 });
    pdf.text(`${amount(snapshot.netMinor)} ${CURRENCY}`, totalX + 100, y, {
      width: right - totalX - 100,
      align: "right",
    });
    y = pdf.y + 16;

    const contributions = rowsFor("contribution");
    table("Employer contributions", contributions, [
      "Total employer contributions",
      snapshot.employerCostMinor - snapshot.grossMinor,
    ]);
    ensureSpace(18);
    amountRow(["Total employer cost", snapshot.employerCostMinor], true);
    y += 12;

    if (draft.particulars) {
      ensureSpace(35);
      pdf
        .font(fonts.bold)
        .fontSize(9)
        .fillColor(C.dark)
        .text("Payroll particulars", MARGIN, y, { width });
      pdf
        .font(fonts.regular)
        .text(cleanText(draft.particulars), MARGIN, pdf.y + 4, { width });
      y = pdf.y + 12;
    }

    const salary = document.obligations.find((o) => o.kind === "salary");
    const salaryState = document.voided
      ? "Voided"
      : salary?.outstandingMinor === 0
        ? "Paid"
        : salary && salary.outstandingMinor < salary.amountMinor
          ? "Part paid"
          : "Unpaid";
    const wagePayments: AmountRow[] = document.payments
      .filter(
        (payment) =>
          !payment.reversedAt && payment.owedMovementId === salary?.movementId,
      )
      .map((payment) => [fmtDate(payment.date), payment.amountMinor]);
    ensureSpace(75);
    pdf
      .font(fonts.bold)
      .fontSize(9)
      .fillColor(C.dark)
      .text(`Current wage payment status: ${salaryState}`, MARGIN, y, {
        width,
      });
    y = pdf.y + 5;
    table("Recorded wage payments", wagePayments, [
      "Wages outstanding",
      salary?.outstandingMinor ?? 0,
    ]);

    const { start, count } = pdf.bufferedPageRange();
    for (let page = start; page < start + count; page++) {
      pdf.switchToPage(page);
      if (document.voided) drawStatusStamp(pdf, fonts.bold, "VOID");
      const footerY = pdf.page.height - 53.75;
      rule(MARGIN, footerY);
      pdf.page.margins.bottom = 0;
      pdf
        .font(fonts.regular)
        .fontSize(8)
        .fillColor(C.subtle)
        .text(reference, MARGIN, footerY + 8, { width: leftWidth });
      pdf
        .fillColor(C.dark)
        .text(
          `Page ${page - start + 1} of ${count}`,
          rightColumn,
          footerY + 8,
          { width: rightWidth, align: "right" },
        );
      pdf.page.margins.bottom = FOOTER;
    }
    pdf.end();
  });
}
