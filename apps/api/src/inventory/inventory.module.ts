import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { InventoryController } from './inventory.controller.js';
import { PurchaseOrdersController } from './purchase-orders.controller.js';

/** Items, branch stores with batches and expiry, the stock ledger, and purchase orders to suppliers. */
@Module({
  imports: [EntitlementsModule],
  controllers: [InventoryController, PurchaseOrdersController],
})
export class InventoryModule {}
