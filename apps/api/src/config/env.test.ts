import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

const base = {
  PLATFORM_HOST: 'console.example.com',
  TENANT_BASE_DOMAIN: 'example.com',
  APP_DATABASE_URL: 'postgresql://labflow_app:x@db/labflow',
  PLATFORM_DATABASE_URL: 'postgresql://labflow_platform:x@db/labflow',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  MASTER_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};
const smtp = { MAIL_DRIVER: 'smtp', SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'LabFlow <no-reply@example.com>' };

describe('loadEnv', () => {
  it('accepts a complete configuration and defaults secure cookies in production', () => {
    expect(loadEnv({ ...base, ...smtp, NODE_ENV: 'production' }).COOKIE_SECURE).toBe(true);
  });

  it('rejects the app and platform roles sharing one connection', () => {
    expect(() => loadEnv({ ...base, PLATFORM_DATABASE_URL: base.APP_DATABASE_URL })).toThrow(/APP_DATABASE_URL/);
  });

  it('rejects short secrets and a malformed master key', () => {
    expect(() => loadEnv({ ...base, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadEnv({ ...base, MASTER_ENCRYPTION_KEY: 'abc' })).toThrow(/MASTER_ENCRYPTION_KEY/);
  });

  it('rejects insecure cookies in production', () => {
    expect(() => loadEnv({ ...base, ...smtp, NODE_ENV: 'production', COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/);
  });

  it('rejects hosts with a scheme or port', () => {
    expect(() => loadEnv({ ...base, PLATFORM_HOST: 'https://console.example.com' })).toThrow(/PLATFORM_HOST/);
  });

  it('refuses the log mail driver in production, since it prints codes to the log', () => {
    expect(loadEnv({ ...base }).MAIL_DRIVER).toBe('log');
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/MAIL_DRIVER/);
  });

  it('requires a host and sender for smtp, and user and password together', () => {
    expect(() => loadEnv({ ...base, MAIL_DRIVER: 'smtp' })).toThrow(/SMTP_HOST[\s\S]*MAIL_FROM/);
    expect(() => loadEnv({ ...base, ...smtp, SMTP_USER: 'u' })).toThrow(/SMTP_PASSWORD/);
    expect(loadEnv({ ...base, ...smtp, SMTP_USER: 'u', SMTP_PASSWORD: 'p' }).SMTP_PORT).toBe(587);
  });
});
