import { Module } from '@nestjs/common';
import { BillingSettingsController } from './billing-settings.controller.js';
import { BillingSettingsService } from './billing-settings.js';
import { LifecycleScheduler } from './lifecycle.scheduler.js';
import { PlansController } from './plans.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';
import { TenantsController } from './tenants.controller.js';

@Module({
  controllers: [PlansController, TenantsController, BillingSettingsController],
  providers: [SubscriptionsService, BillingSettingsService, LifecycleScheduler],
  exports: [SubscriptionsService],
})
export class PlatformModule {}
