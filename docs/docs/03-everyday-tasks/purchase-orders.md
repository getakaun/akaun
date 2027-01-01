---
sidebar_position: 8
---

# Purchase orders

Use **Purchase Orders** to send an order to a supplier and keep the delivery, invoice and supporting documents together. Issuing a purchase order and recording a receipt do not post accounting entries.

## Issue an order

1. Choose **Purchase Orders → New purchase order** and select a supplier from Contacts.
2. Choose the supplier’s currency and enter your items, quantities and unit prices. Add the ship-to address, expected delivery date, and any payment and shipping terms.
3. Save the draft and choose **Issue purchase order**. Download or print the PDF and share it with the supplier. **Mark as sent** records that you sent it. The PDF uses the configured quotation layout and company letterhead settings.
4. Use **Amend** to change an issued order. Akaun keeps the original PDF available alongside each new revision.

## Receive the goods and link the bill

- Use **Record receipt** for each delivery. Enter the shipment reference and the accepted and rejected quantities. A rejected item stays outstanding until you receive a replacement or close the remaining order.
- Add the supplier’s pro forma invoice, packing list, transport or customs document, and remittance evidence under **Supporting documents**. Use the same shipment reference on related files.
- Use **Import bill** to confirm a supplier invoice to Accounts Payable. Return to the order and choose **Match confirmed bill** or **Link bill**. Enter the supplier invoice number and the quantities and prices on the bill.
- Akaun compares each bill with the ordered prices and available accepted quantities. A bill that needs review can be saved before all goods arrive. Allocating a payment to that bill requires either a match or a finance user with **Clear payment exceptions** to record a reason.

Payment and reconciliation stay in Records. The purchase order shows linked bills and applied payments. Use **Download summary** to keep an audit copy.

## Import costs

Under **Import costs**, link separately booked freight, insurance, duty and broker expenses to their shipment. The summary uses each linked record’s amount in the book currency. An expense can be linked once, so an amount already included in a linked supplier bill should stay there. Stock valuation and accounting for deposits, exchange differences and period-end accruals follow your accounting process.

An administrator can grant access under **Settings → Users and groups → Purchase Orders**. Choose the read, issue, receive and matching permissions appropriate to each role. Grant payment exception clearance explicitly.
