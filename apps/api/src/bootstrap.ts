import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { CSV_MAX_BYTES } from './catalog/import/csv.js';
import type { Env } from './config/env.js';
import { MAX_UPLOAD_BYTES, UPLOAD_TYPES } from './files/file-store.service.js';

/** Shared by the real server and the test harness. */
export function configureApp(app: INestApplication, env: Env): void {
  const express = app as NestExpressApplication;
  if (env.TRUST_PROXY > 0) express.set('trust proxy', env.TRUST_PROXY);
  express.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  // Uploads (receipt images, PDFs) arrive as the raw request body; anything else keeps the JSON parser.
  express.useBodyParser('raw', { type: [...UPLOAD_TYPES], limit: MAX_UPLOAD_BYTES });
  // Catalog files for import (checked and parsed by the import itself, never stored).
  express.useBodyParser('raw', { type: ['text/csv'], limit: CSV_MAX_BYTES });
  app.enableCors({ origin: env.CORS_ORIGINS, credentials: true, allowedHeaders: ['Content-Type', 'x-csrf-token', 'Idempotency-Key', 'X-File-Name'] });
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.enableShutdownHooks();
}
