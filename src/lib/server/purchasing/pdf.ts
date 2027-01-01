import { currencyDecimals } from "$lib/currency.js";
import { quantityScale, type PurchaseDocument } from "$lib/purchase-orders.js";
import type { LedgerDb } from "../ledger/types.js";
import { renderDocumentPdf } from "../pdf/sales-pdf.js";
import { SETTING_KEYS } from "../settings.js";
import { lineTotal, units } from "./schema.js";

export function renderPurchaseOrderPdf(
  db: LedgerDb,
  number: string,
  doc: PurchaseDocument,
) {
  const scale = currencyDecimals(doc.currency);
  const factor = 10 ** scale;
  return renderDocumentPdf(
    db,
    SETTING_KEYS.pdfQuotationLayoutKey,
    number,
    (settings) => ({
      settings,
      docTypeLabel: "PURCHASE ORDER",
      document: {
        purchaseOrderNumber: number,
        recipientLabel: "Supplier",
        issueDate: doc.issueDate,
        deliveryDate: doc.deliveryDate,
        reference: doc.reference,
        currency: doc.currency,
        contactName: doc.supplierName,
        contactAddress: doc.supplierAddress,
        contactRegistrationNo: doc.supplierRegistration,
        contactPhone: doc.supplierPhone,
        notes: doc.notes,
        terms: [
          doc.shipTo && `Ship to: ${doc.shipTo}`,
          doc.incoterm && `Incoterm: ${doc.incoterm}`,
          doc.terms,
        ]
          .filter(Boolean)
          .join("\n"),
        lines: doc.lines.map((line) => ({
          description: [
            line.description,
            line.sku && `SKU ${line.sku}`,
            `Unit: ${line.unit}`,
          ]
            .filter(Boolean)
            .join("\n"),
          quantity: Number(line.quantity),
          unitPrice: Number(line.unitPrice),
          unitPriceDecimals: Math.max(
            scale,
            line.unitPrice.split(".")[1]?.replace(/0+$/, "").length ?? 0,
          ),
          lineTotal:
            lineTotal(
              units(line.quantity, quantityScale),
              line.unitPrice,
              scale,
            ) / factor,
        })),
        subtotal: doc.totalMinor / factor,
        total: doc.totalMinor / factor,
      },
    }),
  );
}
