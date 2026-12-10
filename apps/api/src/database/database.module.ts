import { Global, Module } from '@nestjs/common';
import { PlatformDb } from './platform-db.service.js';
import { TenantDb } from './tenant-db.service.js';

@Global()
@Module({ providers: [TenantDb, PlatformDb], exports: [TenantDb, PlatformDb] })
export class DatabaseModule {}
