import type { RequestHandler } from "./$types.js";
import { db } from "$lib/server/db/client.js";
import { can } from "$lib/server/permissions.js";
import { purchaseId } from "$lib/server/purchasing/http.js";
import {
  findOrder,
  purchaseOrderDetail,
} from "$lib/server/purchasing/queries.js";
import { purchaseStatusLabels, quantityScale } from "$lib/purchase-orders.js";
import { formatMinor } from "$lib/server/ledger/money.js";
import { getSetting, SETTING_KEYS } from "$lib/server/settings.js";
import { currencyDecimals, DEFAULT_CURRENCY } from "$lib/currency.js";

export const GET: RequestHandler = ({ locals, params }) => {
  if (!can(locals, "purchaseOrders.read"))
    return new Response("Forbidden", { status: 403 });
  const order = findOrder(db, purchaseId(params.id));
  if (!order) return new Response("Not found", { status: 404 });
  const recordsRead = can(locals, "records.read");
  const detail = purchaseOrderDetail(db, order, recordsRead);
  const number = detail.revisions[0]?.number ?? `Draft-${order.id}`;
  const doc = detail.document;
  const base = getSetting(db, SETTING_KEYS.currencyCode) ?? DEFAULT_CURRENCY;
  const costAmount = (value: number) => `${base} ${formatMinor(value)}`;
  const output = [
    `Purchase order ${number}`,
    detail.supplierName,
    purchaseStatusLabels[order.status],
    order.closeReason ?? "",
    doc
      ? `Total ${formatMinor(doc.totalMinor, currencyDecimals(doc.currency))} ${doc.currency}`
      : "",
    "",
    "Revisions",
    ...detail.revisions.map(
      (rev) =>
        `${rev.number} · ${rev.issueDate} · ${rev.sentAt ? "Sent" : "Issued"}${rev.reason ? ` · ${rev.reason}` : ""}`,
    ),
    "",
    "Ordered and received quantities",
    ...detail.progress.map(
      (line) =>
        `${line.description} · ${line.unit} · ordered ${line.quantity} · accepted ${formatMinor(line.accepted, quantityScale)} · rejected ${formatMinor(line.rejected, quantityScale)} · billed ${formatMinor(line.billed, quantityScale)}`,
    ),
    "",
    "Goods receipts",
    ...detail.receipts.flatMap((receipt) => [
      `#${receipt.id} · revision ${receipt.revision} · ${receipt.date} · ${receipt.shipment || "No shipment reference"}${receipt.reversedAt ? ` · Reversed: ${receipt.reversalReason}` : ""}`,
      ...receipt.lines.map(
        (part) =>
          `  ${detail.progress.find((line) => line.key === part.key)?.description ?? part.key} · accepted ${formatMinor(part.accepted, quantityScale)} · rejected ${formatMinor(part.rejected, quantityScale)}${part.lot ? ` · Lot ${part.lot}` : ""}`,
      ),
    ]),
    ...(recordsRead
      ? [
          "",
          "Supplier bills",
          ...detail.billing.flatMap((bill) => [
            `${bill.invoiceNumber ?? "Bill"} · ${bill.recordNumber ?? "Record unavailable"}${bill.voided ? " · Voided" : ""}${bill.paid ? " · Paid" : ""}`,
            ...bill.settlements.map(
              (payment) =>
                `  Payment ${payment.recordNumber ?? payment.recordId} · ${payment.date}`,
            ),
            ...bill.issues.map((issue) => `  ${issue}`),
            ...(bill.clearance ? [`  Payment cleared: ${bill.clearance}`] : []),
          ]),
        ]
      : []),
    ...(detail.costs
      ? [
          "",
          "Import costs",
          `Supplier bills · ${costAmount(detail.costs.supplierBillMinor)}`,
          `Recorded import cost · ${costAmount(detail.costs.totalMinor)}`,
          ...detail.costs.charges.map(
            (charge) =>
              `${charge.shipment} · ${charge.kind} · ${charge.recordNumber ?? "Record unavailable"} · ${charge.excluded ? "Excluded" : costAmount(charge.amountMinor)}`,
          ),
        ]
      : []),
    "",
    "Supporting documents",
    ...detail.attachments.map(
      (file) =>
        `${file.kind} · ${file.filename}${file.shipment ? ` · ${file.shipment}` : ""}`,
    ),
  ];
  return new Response(output.join("\n") + "\n", {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${number.replace(/[^a-zA-Z0-9._-]/g, "_")}-summary.txt"`,
      "Cache-Control": "private, no-store",
    },
  });
};
