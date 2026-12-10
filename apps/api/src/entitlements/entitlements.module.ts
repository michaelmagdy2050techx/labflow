import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { EntitlementService } from './entitlements.service.js';
import { FeatureGuard } from './feature.guard.js';

@Global()
@Module({
  providers: [EntitlementService, { provide: APP_GUARD, useClass: FeatureGuard }],
  exports: [EntitlementService],
})
export class EntitlementsModule {}
