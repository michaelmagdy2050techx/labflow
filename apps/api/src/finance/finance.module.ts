import { Module } from '@nestjs/common';
import { IdempotencyService } from '../common/idempotency.service.js';
import { OrdersController } from '../orders/orders.controller.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { CashController } from './cash.controller.js';
import { PaymentsController } from './payments.controller.js';
import { FinanceReportsController } from './reports.controller.js';

/** Orders at reception, their invoices, payments, refunds, the branch cash drawer and money reports. */
@Module({
  imports: [EntitlementsModule],
  controllers: [OrdersController, PaymentsController, CashController, FinanceReportsController],
  providers: [IdempotencyService],
})
export class FinanceModule {}
