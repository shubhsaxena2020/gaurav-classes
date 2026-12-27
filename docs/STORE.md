# Store and billing

**Public checkout** lives at `/store`. Signed-in students and parents use **Store** (`/shop`) and **My orders** (`/shop/orders`) for the selected student. Guests track with the order number and phone. The lookup returns status and total only. Checkout reserves stock immediately. Release uncollected reservations by cancelling the order. IP limits and a hidden field protect both forms.

**At the counter**, owners and centre admins manage products at `/products`. Teachers see the active catalogue only. Use JPEG or PNG photos up to 350 KB. The price, batch entitlement and physical quantities are captured at sale. A course unlocks the selected batch and a test series unlocks only its published tests. Configure a dedicated batch for the intended content. Full settlement activates access. Reversal removes the purchase grant without changing ordinary enrolments.

1. Open **Orders** (`/orders`), search by customer, phone, number or UTR and open the order. Verify the student before linking a guest purchase. A digital purchase needs a student. A matching phone alone never links accounts.
2. Check the actual receipt of funds before **Confirm payment**. This issues one bill and moves the order to Paid. A typed UTR never confirms payment. No gateway or automatic WhatsApp messages are involved.
3. Select orders for packing slips, mark Ready, then Handed over. For returns, record the reason and cancel or issue a full credit note from the bill. This returns stock, records refunds in the original modes on the reversal day and keeps the original record. Return funds separately.

**Bills** (`/bills`) accepts a student search or walk-in. Use F2 for item search, Enter for the first match, or **Custom** for free text. Adjust quantity, discount and optional GST by line. GST uses the discounted amount and any odd tax paisa goes to SGST. Round-off applies once to the final total. Blank received means full payment. Enter 0 for unpaid. Ctrl+Enter issues the bill. Use **Bill history** to print A4, A5 or 80 mm, share text, collect a balance or duplicate a sale. Disable browser headers and footers and use the matching paper size at 100%.

The next open instalment per enrolment already includes its fee adjustments. Payments go to fees first using existing receipts, then to store collections. Settle remaining amounts through the bill. Refund linked fees through the bill too. Cash close counts each amount once. Numbers run per centre and April–March year with a separate credit sequence. Configure UPI at the centre and optional `CENTRE_GSTIN` before issuing bills.

**Reports** at `/orders/reports` include daily billed totals, net product sales before bill round-off, outstanding balances and active stock at five units or fewer. CSV downloads are scoped and audited. Demo products and prices are in `src/db/seed-store.ts`. The coordinator connects `src/server/store-events.ts` to live updates. Migration `0027_store` follows the live lane’s 0026 when merged.
