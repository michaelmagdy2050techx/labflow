import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { CryptoModule } from './crypto/crypto.module.js';
import { DatabaseModule } from './database/database.module.js';
import { EntitlementsModule } from './entitlements/entitlements.module.js';
import { HealthController } from './health/health.controller.js';
import { RbacModule } from './rbac/rbac.module.js';
import { MessagingModule } from './messaging/messaging.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { LabModule } from './lab/lab.module.js';
import { PatientsModule } from './patients/patients.module.js';
import { ConsentsModule } from './consents/consents.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { LimsModule } from './lims/lims.module.js';
import { BookingModule } from './booking/booking.module.js';
import { PortalModule } from './portal/portal.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { DoctorsModule } from './doctors/doctors.module.js';
import { DiscountsModule } from './discounts/discounts.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { RegistrationController } from './public/registration.controller.js';
import { RedisModule } from './redis/redis.module.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantSubscriptionController } from './subscription/tenant-subscription.controller.js';
import { TenantProfileController } from './tenant-profile/tenant-profile.controller.js';

@Module({})
export class AppModule {
  static register(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [ConfigModule.forRoot(env), DatabaseModule, RedisModule, CryptoModule, AuditModule, TenancyModule, AuthModule, EntitlementsModule, RbacModule, MessagingModule, PlatformModule, LabModule, PatientsModule, ConsentsModule, CatalogModule, FinanceModule, LimsModule, InventoryModule, BookingModule, PortalModule, DoctorsModule, DiscountsModule, DocumentsModule],
      controllers: [HealthController, TenantProfileController, RegistrationController, TenantSubscriptionController],
      providers: [{ provide: APP_FILTER, useClass: HttpExceptionFilter }],
    };
  }
}
