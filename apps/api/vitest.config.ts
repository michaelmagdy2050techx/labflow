import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

/** Same server and roles as development, separate database: <name>_test. */
function testDb(url: string | undefined): string {
  if (!url) throw new Error('Database URLs missing: copy .env.example to .env');
  const u = new URL(url);
  u.pathname = `${u.pathname.replace(/^\//, '')}_test`;
  return u.toString();
}

const testEnv: Record<string, string> = {
  NODE_ENV: 'test',
  PLATFORM_HOST: 'console.lab.test',
  TENANT_BASE_DOMAIN: 'lab.test',
  MIGRATION_DATABASE_URL: testDb(process.env['MIGRATION_DATABASE_URL']),
  APP_DATABASE_URL: testDb(process.env['APP_DATABASE_URL']),
  PLATFORM_DATABASE_URL: testDb(process.env['PLATFORM_DATABASE_URL']),
  REDIS_URL: process.env['TEST_REDIS_URL'] ?? 'redis://localhost:6379/15',
  JWT_ACCESS_SECRET: 'test-access-secret-test-access-secret-0000',
  JWT_REFRESH_SECRET: 'test-refresh-secret-test-refresh-secret-000',
  MASTER_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  COOKIE_SECURE: 'false',
  TENANT_CACHE_TTL_SECONDS: '0',
  RUN_SCHEDULER: 'false',
};

// globalSetup runs in the main process and needs the same variables.
Object.assign(process.env, testEnv);

export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    hookTimeout: 60_000,
    env: testEnv,
  },
});
