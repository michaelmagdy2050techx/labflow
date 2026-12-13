import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const secret = z.string().min(32, { message: 'must be at least 32 characters' });
const hostname = z
  .string()
  .min(1)
  .transform((v) => v.toLowerCase())
  .refine((v) => /^[a-z0-9.-]+$/.test(v), { message: 'must be a bare hostname (no scheme, port or path)' });

/** Validated once at startup. A missing or invalid variable stops the API from booting. */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(4000),
    /** Host that serves the platform console API. */
    PLATFORM_HOST: hostname,
    /** Parent domain of tenant subdomains: {slug}.TENANT_BASE_DOMAIN */
    TENANT_BASE_DOMAIN: hostname,
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:3000')
      .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),

    /** labflow_app: tenant requests, Row Level Security enforced. */
    APP_DATABASE_URL: z.string().min(1),
    /** labflow_platform: platform modules and cross-tenant jobs only. */
    PLATFORM_DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

    JWT_ACCESS_SECRET: secret,
    JWT_REFRESH_SECRET: secret,
    MASTER_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
      message: 'must be 32 bytes encoded as base64 (openssl rand -base64 32)',
    }),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    /** Platform console session (docs/11 §2: 8 h). */
    PLATFORM_REFRESH_TTL_SECONDS: z.coerce.number().int().positive().default(8 * 3600),
    /** Lab staff session (12 h). */
    STAFF_REFRESH_TTL_SECONDS: z.coerce.number().int().positive().default(12 * 3600),
    COOKIE_SECURE: bool.optional(),
    /**
     * Port the lab's web pages are served on, for links in messages sent by background jobs (no request to copy
     * the host from). Leave empty when the site is on the standard port, as in production.
     */
    PUBLIC_WEB_PORT: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(65535).optional()),
    /** Run the subscription lifecycle job in this process (one instance is elected by a Redis lock). */
    RUN_SCHEDULER: bool.default(true),
    /** Product name used in outgoing messages (temporary platform name; never a tenant's name). */
    PLATFORM_NAME: z.string().min(1).default('LabFlow'),
    /**
     * Outgoing email. `smtp` works with any SMTP provider (including free tiers); `log` writes messages,
     * codes included, to the server log instead of sending them: development and tests only.
     */
    MAIL_DRIVER: z.enum(['log', 'smtp']).default('log'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    /** true = TLS from the first byte (usually port 465); false = STARTTLS upgrade (usually 587). */
    SMTP_SECURE: bool.default(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    MAIL_FROM: z.string().optional(),
    /**
     * Where uploaded files (expense receipts, …) are kept, encrypted. `local` = a directory on this server's
     * disk: fine for one server with backups of that directory; several API servers need shared storage.
     */
    FILE_DRIVER: z.enum(['local']).default('local'),
    FILE_STORAGE_DIR: z.string().min(1).default('./var/files'),
    /**
     * Chromium used to make PDF reports and labels. Empty: the browser installed for playwright-core
     * (`npx playwright-core install chromium`, or PLAYWRIGHT_BROWSERS_PATH). In a container, the distro's
     * chromium package, e.g. /usr/bin/chromium.
     */
    PDF_BROWSER_PATH: z.string().optional(),
    /** Seconds a resolved host stays cached. */
    TENANT_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).default(60),
  })
  .superRefine((env, ctx) => {
    if (env.APP_DATABASE_URL === env.PLATFORM_DATABASE_URL) {
      ctx.addIssue({ code: 'custom', path: ['APP_DATABASE_URL'], message: 'must use a different role than PLATFORM_DATABASE_URL' });
    }
    if (env.PLATFORM_HOST === env.TENANT_BASE_DOMAIN) {
      ctx.addIssue({ code: 'custom', path: ['PLATFORM_HOST'], message: 'must differ from TENANT_BASE_DOMAIN' });
    }
    if (env.NODE_ENV === 'production' && env.MAIL_DRIVER === 'log') {
      ctx.addIssue({ code: 'custom', path: ['MAIL_DRIVER'], message: 'log prints verification codes to the server log and is refused in production; use smtp' });
    }
    if (env.MAIL_DRIVER === 'smtp') {
      for (const k of ['SMTP_HOST', 'MAIL_FROM'] as const) if (!env[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'required when MAIL_DRIVER=smtp' });
      if (!!env.SMTP_USER !== !!env.SMTP_PASSWORD) ctx.addIssue({ code: 'custom', path: ['SMTP_PASSWORD'], message: 'SMTP_USER and SMTP_PASSWORD go together' });
    }
    if (env.NODE_ENV === 'production' && env.COOKIE_SECURE === false) {
      ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'cannot be false in production' });
    }
  })
  .transform((env) => ({ ...env, COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production' }));

export type Env = z.output<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment variables:\n${issues.join('\n')}`);
  }
  return parsed.data;
}
