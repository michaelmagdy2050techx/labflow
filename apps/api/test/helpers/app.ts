import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { loadEnv } from '../../src/config/env.js';
import { PlatformDb } from '../../src/database/platform-db.service.js';
import { TenantDb } from '../../src/database/tenant-db.service.js';
import { RedisService } from '../../src/redis/redis.module.js';

export interface TestApp {
  app: INestApplication;
  platformDb: PlatformDb;
  tenantDb: TenantDb;
  redis: RedisService;
  close(): Promise<void>;
}

export async function createTestApp(): Promise<TestApp> {
  const env = loadEnv();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(env)] }).compile();
  const app = moduleRef.createNestApplication({ logger: process.env["TEST_LOG"] ? undefined : false });
  configureApp(app, env);
  await app.init();
  const redis = app.get(RedisService);
  await redis.flushdb();
  return {
    app,
    platformDb: app.get(PlatformDb),
    tenantDb: app.get(TenantDb),
    redis,
    close: () => app.close(),
  };
}
