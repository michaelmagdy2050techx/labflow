-- At most one OPEN invoice per subscription; backs the check in SubscriptionsService.issueInvoice against races.
CREATE UNIQUE INDEX "subscription_invoice_one_open" ON "SubscriptionInvoice" ("subscriptionId") WHERE "status" = 'OPEN';
