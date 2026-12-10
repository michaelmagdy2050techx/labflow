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
    /** Run the subscription lifecycle job in this process (one instance is elected by a Redis lock). */
    RUN_SCHEDULER: bool.default(true),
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
