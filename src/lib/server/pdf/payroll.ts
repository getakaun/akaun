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
const WAGE_COLUMN_GAP = 20;
const CURRENCY = "MYR";
const wholeAmount = new Intl.NumberFormat("en-MY");

type AmountRow = [label: string, minor: number];
type AmountTable = { title: string; rows: AmountRow[]; total: AmountRow };
type RemittanceRow = {
  label: string;
  amounts: [
    employee: number | null,
    employer: number | null,
    total: number | null,
  ];
  detail?: boolean;
};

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

    function rule(
      x: number,
      top: number,
      color: string = C.light,
      end = right,
    ) {
      pdf
        .moveTo(x, top)
        .lineTo(end, top)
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

    function rowHeight(label: string, labelWidth: number, bold = false) {
      return (
        pdf
          .font(bold ? fonts.bold : fonts.regular)
          .fontSize(9.5)
          .heightOfString(cleanText(label), { width: labelWidth }) + 4
      );
    }

    function amountRow(
      [label, minor]: AmountRow,
      x: number,
      columnWidth: number,
      bold = false,
    ) {
      pdf
        .font(bold ? fonts.bold : fonts.regular)
        .fontSize(9.5)
        .fillColor(C.dark)
        .text(cleanText(label), x, y, {
          width: columnWidth - amountWidth - 12,
        });
      pdf.text(amount(minor), x + columnWidth - amountWidth, y, {
        width: amountWidth,
        align: "right",
      });
    }

    // The two wage columns share row heights and page breaks, including their totals.
    function amountTables(tables: AmountTable[], spaceAfter = 0) {
      const gap = WAGE_COLUMN_GAP;
      const columnWidth = (width - gap * (tables.length - 1)) / tables.length;
      const labelWidth = columnWidth - amountWidth - 12;
      const columns = tables.map((table, index) => ({
        ...table,
        x: MARGIN + index * (columnWidth + gap),
      }));
      const headerHeight = 20;
      function header() {
        for (const { title, x } of columns) {
          const end = x + columnWidth;
          pdf.font(fonts.bold).fontSize(9).fillColor(C.dark).text(title, x, y, {
            width: labelWidth,
          });
          pdf.fontSize(7.5).text(`Amount (${CURRENCY})`, end - amountWidth, y, {
            width: amountWidth,
            align: "right",
          });
          rule(x, y + 13, C.dark, end);
        }
        y += headerHeight;
      }

      const rowCount = Math.max(...columns.map(({ rows }) => rows.length));
      const rowHeightAt = (index: number) =>
        Math.max(
          ...columns.map(({ rows }) =>
            rows[index] ? rowHeight(rows[index][0], labelWidth) : 0,
          ),
        );
      const totalsHeight = Math.max(
        ...columns.map(({ total }) => rowHeight(total[0], labelWidth, true)),
      );
      const totalsGap = rowCount ? 7 : 0;
      const spaceForTotals = totalsHeight + totalsGap + 10 + spaceAfter;
      ensureSpace(
        headerHeight + rowHeightAt(0) + (rowCount <= 1 ? spaceForTotals : 0),
      );
      header();
      for (let index = 0; index < rowCount; index++) {
        const height = rowHeightAt(index);
        if (
          ensureSpace(height + (index === rowCount - 1 ? spaceForTotals : 0))
        ) {
          header();
        }
        for (const { rows, x } of columns) {
          if (rows[index]) amountRow(rows[index], x, columnWidth);
        }
        y += height;
      }
      if (totalsGap) {
        for (const { x } of columns) rule(x, y, C.light, x + columnWidth);
        y += totalsGap;
      }
      for (const { total, x } of columns)
        amountRow(total, x, columnWidth, true);
      y += totalsHeight + 10;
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
    const deductionsMinor = snapshot.grossMinor - snapshot.netMinor;
    const contributionsMinor = snapshot.employerCostMinor - snapshot.grossMinor;
    amountTables(
      [
        {
          title: "Earnings",
          rows: [["Base wages", baseWages], ...earnings],
          total: ["Gross wages", snapshot.grossMinor],
        },
        {
          title: "Deductions",
          rows: rowsFor("deduction"),
          total: ["Total deductions", deductionsMinor],
        },
      ],
      44,
    );

    const totalX = MARGIN + (width + WAGE_COLUMN_GAP) / 2;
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

    // The issued groups work for both statutory and custom items, even if
    // their setup is renamed or remapped after the payslip is approved.
    const remittanceRows = snapshot.mappings.flatMap(
      ({ kind, label }): RemittanceRow[] => {
        const group = items.filter((item) => item.remittanceKey === kind);
        if (!group.length) return [];
        const employee = group.reduce(
          (total, item) =>
            total + (item.type === "deduction" ? item.amountMinor : 0),
          0,
        );
        const employer = group.filter((item) => item.type === "contribution");
        const employerTotal = employer.reduce(
          (total, item) => total + item.amountMinor,
          0,
        );
        const singleItem = employer.length === 1 ? employer[0].name : null;
        const rows: RemittanceRow[] = [
          {
            label:
              singleItem && singleItem !== label
                ? `${label} (${singleItem})`
                : label,
            amounts: [employee, employerTotal, employee + employerTotal],
          },
        ];
        if (employer.length > 1) {
          rows.push(
            ...employer.map(
              ({ name, amountMinor }): RemittanceRow => ({
                label: name,
                amounts: [null, amountMinor, null],
                detail: true,
              }),
            ),
          );
        }
        return rows;
      },
    );
    const employerCost: AmountRow = [
      "Total employer cost",
      snapshot.employerCostMinor,
    ];
    const employerCostHeight =
      rowHeight(employerCost[0], width - amountWidth - 12, true) + 12;
    if (remittanceRows.length) {
      const headers = ["Employee", "Employer", "Total"];
      const labelWidth = width - headers.length * amountWidth - 12;
      const amountX = (index: number) =>
        right - (headers.length - index) * amountWidth;
      const total: RemittanceRow = {
        label: "Total deductions and contributions",
        amounts: [
          deductionsMinor,
          contributionsMinor,
          deductionsMinor + contributionsMinor,
        ],
      };
      function remittanceHeader() {
        pdf
          .font(fonts.bold)
          .fontSize(9)
          .fillColor(C.dark)
          .text(
            `Deductions and contributions this period (${CURRENCY})`,
            MARGIN,
            y,
            { width },
          );
        y = pdf.y + 4;
        pdf.fontSize(7.5);
        headers.forEach((label, index) =>
          pdf.text(label, amountX(index), y, {
            width: amountWidth,
            align: "right",
          }),
        );
        rule(MARGIN, y + 12, C.dark);
        y += 18;
      }
      function remittanceRow(
        { label, amounts, detail }: RemittanceRow,
        bold = false,
      ) {
        const indent = detail ? 10 : 0;
        pdf
          .font(bold ? fonts.bold : fonts.regular)
          .fontSize(9.5)
          .fillColor(detail ? C.subtle : C.dark)
          .text(cleanText(label), MARGIN + indent, y, {
            width: labelWidth - indent,
          });
        const rowBottom = pdf.y;
        amounts.forEach((minor, index) => {
          if (minor !== null) {
            pdf.text(amount(minor), amountX(index), y, {
              width: amountWidth,
              align: "right",
            });
          }
        });
        y = rowBottom + 4;
      }
      const closingHeight =
        7 + rowHeight(total.label, labelWidth, true) + 10 + employerCostHeight;
      ensureSpace(
        36 +
          rowHeight(remittanceRows[0].label, labelWidth) +
          (remittanceRows.length === 1 ? closingHeight : 0),
      );
      remittanceHeader();
      for (const [index, row] of remittanceRows.entries()) {
        const height = rowHeight(row.label, labelWidth - (row.detail ? 10 : 0));
        const after = index === remittanceRows.length - 1 ? closingHeight : 0;
        if (ensureSpace(height + after)) remittanceHeader();
        remittanceRow(row);
      }
      rule(MARGIN, y);
      y += 7;
      remittanceRow(total, true);
      y += 10;
    }
    ensureSpace(employerCostHeight);
    amountRow(employerCost, MARGIN, width, true);
    y += employerCostHeight;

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
    amountTables([
      {
        title: "Recorded wage payments",
        rows: wagePayments,
        total: ["Wages outstanding", salary?.outstandingMinor ?? 0],
      },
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
