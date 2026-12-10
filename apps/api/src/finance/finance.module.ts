import { Module } from '@nestjs/common';
import { IdempotencyService } from '../common/idempotency.service.js';
import { OrdersController } from '../orders/orders.controller.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { CashController } from './cash.controller.js';
import { PaymentsController } from './payments.controller.js';

/** Orders at reception, their invoices, payments, refunds and the branch cash drawer. */
@Module({
  imports: [EntitlementsModule],
  controllers: [OrdersController, PaymentsController, CashController],
  providers: [IdempotencyService],
})
export class FinanceModule {}
