import { fileURLToPath } from 'node:url';
import 'reflect-metadata';
import { config } from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { configureApp } from './bootstrap.js';
import { loadEnv } from './config/env.js';

config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

async function main(): Promise<void> {
  const env = loadEnv();
  const app = await NestFactory.create(AppModule.register(env));
  configureApp(app, env);
  if (env.NODE_ENV !== 'production') {
    const doc = new DocumentBuilder().setTitle('LabFlow API').setVersion('0.1.0').build();
    SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, doc));
  }
  await app.listen(env.API_PORT);
}

void main();
