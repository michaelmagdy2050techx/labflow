-- DropIndex
DROP INDEX "PlanPrice_planId_interval_currency_isActive_key";

-- CreateIndex
CREATE INDEX "PlanPrice_planId_interval_currency_idx" ON "PlanPrice"("planId", "interval", "currency");

-- Only one active price per plan, interval and currency; any number of historical (inactive) prices.
CREATE UNIQUE INDEX plan_price_one_active ON "PlanPrice" ("planId", "interval", "currency") WHERE "isActive";
