import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { PrismaClient } from '../generated/prisma/client.js';

/**
 * Unscoped client (`labflow_platform`, bypasses RLS). Only for:
 *  - platform console modules,
 *  - resolving the tenant from the Host header (before any tenant is known),
 *  - authentication/session lookups that must happen before a tenant context exists,
 *  - cross-tenant platform jobs (billing, retention).
 * Tenant feature modules must use TenantDb instead.
 */
@Injectable()
export class PlatformDb extends PrismaClient implements OnModuleDestroy {
  constructor(@InjectEnv() env: Env) {
    super({ adapter: new PrismaPg({ connectionString: env.PLATFORM_DATABASE_URL }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
