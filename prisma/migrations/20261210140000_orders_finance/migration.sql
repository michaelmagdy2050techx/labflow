-- Orders, invoices and payments: database guards behind the API's own checks.

-- One open cash drawer per branch (backs the check in CashSessionsController.open against races).
CREATE UNIQUE INDEX "cash_session_one_open" ON "CashSession" ("tenantId", "branchId") WHERE "status" = 'OPEN';

-- Money never goes negative, and an invoice is never paid beyond its total.
ALTER TABLE "Order" ADD CONSTRAINT "order_amounts_valid"
  CHECK ("subtotal" >= 0 AND "discountTotal" >= 0 AND "visitFee" >= 0 AND "total" >= 0 AND "discountTotal" <= "subtotal" + "visitFee");
ALTER TABLE "OrderItem" ADD CONSTRAINT "order_item_amounts_valid"
  CHECK ("unitPrice" >= 0 AND "discountAmount" >= 0 AND "discountAmount" <= "unitPrice");
ALTER TABLE "Invoice" ADD CONSTRAINT "invoice_amounts_valid"
  CHECK ("total" >= 0 AND "amountPaid" >= 0 AND "balanceDue" >= 0 AND "amountPaid" <= "total");
ALTER TABLE "Payment" ADD CONSTRAINT "payment_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "Refund" ADD CONSTRAINT "refund_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "CashSession" ADD CONSTRAINT "cash_session_float_valid" CHECK ("openingFloat" >= 0 AND ("countedCash" IS NULL OR "countedCash" >= 0));
