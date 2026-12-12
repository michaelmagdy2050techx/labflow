import { Module } from '@nestjs/common';
import { DiscountLogController } from './discount-log.controller.js';
import { DiscountsController } from './discounts.controller.js';

/**
 * Ready-made discounts and promo codes (docs/01 §6.5, §6.10): defined lab-wide, applied at reception next to the
 * manual discount, counted from live orders, and listed in a log for whoever reads the lab's finances.
 */
@Module({
  controllers: [DiscountsController, DiscountLogController],
})
export class DiscountsModule {}
