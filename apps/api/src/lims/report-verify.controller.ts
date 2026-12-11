import { randomInt } from 'node:crypto';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../auth/guards.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { ageInDays } from './reference.js';

/** No 0/O, 1/I/L: printed codes are typed in by hand. 31^10 ≈ 8×10^14 codes. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 10;

export function newVerificationCode(): string {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

/** "سلمى عادل فهمي" → "س. ع. ف.": enough to match the paper in hand, not enough to identify someone. */
export function initials(name: string): string {
  return name.trim().split(/\s+/).filter(Boolean).map((w) => `${[...w][0]}.`).join(' ');
}

const VerifyQuery = z.object({
  code: z
    .string()
    .max(40)
    .transform((v) => v.toUpperCase().replace(/[\s-]/g, '')),
});

/**
 * Public check that a printed report is genuine and still the current version, by the code printed on it.
 * Answers who issued it and when, never the results or the full patient name: the code is printed on paper
 * that passes through many hands. Rate limited per IP; unknown codes get the same answer as malformed ones.
 */
@Public()
@ApiTags('report-verification')
@TenantRoute()
@Controller('v1/public/verify')
export class ReportVerifyController {
  constructor(
    private readonly db: TenantDb,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get()
  async verify(@Query(new ZodPipe(VerifyQuery)) q: z.output<typeof VerifyQuery>, @Meta() meta: RequestMeta) {
    await this.rateLimit.consume(`verify-ip:${meta.ip ?? 'unknown'}`, 30, 3600);
    const tenantId = RequestContextStore.tenant().id;
    return this.db.read(tenantId, async (db) => {
      const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true, nameEn: true } });
      if (q.code.length !== CODE_LENGTH) return { valid: false as const, lab };
      const r = await db.report.findFirst({
        where: { verificationCode: q.code, releasedAt: { not: null } },
        select: {
          id: true, orderId: true, version: true, status: true, releasedAt: true, revokedAt: true,
          order: { select: { orderNo: true, branch: { select: { nameAr: true } }, patient: { select: { fullNameAr: true, sex: true, birthDate: true } } } },
        },
      });
      if (!r) return { valid: false as const, lab };
      const latest = await db.report.findFirst({
        where: { orderId: r.orderId, status: { not: 'REVOKED' }, releasedAt: { not: null } },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, releasedAt: true },
      });
      const state = r.status === 'REVOKED' ? 'REVOKED' : latest && latest.id !== r.id ? 'SUPERSEDED' : 'CURRENT';
      const p = r.order.patient;
      const days = r.releasedAt ? ageInDays(p.birthDate, r.releasedAt) : null;
      return {
        valid: true as const,
        lab,
        state,
        report: { version: r.version, amended: r.status === 'AMENDED', releasedAt: r.releasedAt },
        latest: state === 'SUPERSEDED' && latest ? { version: latest.version, releasedAt: latest.releasedAt } : null,
        order: { orderNo: r.order.orderNo, branch: r.order.branch.nameAr },
        patient: {
          initials: initials(p.fullNameAr),
          sex: p.sex,
          ageYears: days === null ? null : Math.floor(days / 365.25),
        },
      };
    });
  }
}
