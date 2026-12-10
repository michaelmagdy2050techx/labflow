import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { Env } from './config/env.js';

/** Shared by the real server and the test harness. */
export function configureApp(app: INestApplication, env: Env): void {
  const express = app as NestExpressApplication;
  if (env.TRUST_PROXY > 0) express.set('trust proxy', env.TRUST_PROXY);
  express.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: env.CORS_ORIGINS, credentials: true, allowedHeaders: ['Content-Type', 'x-csrf-token', 'Idempotency-Key'] });
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.enableShutdownHooks();
}
