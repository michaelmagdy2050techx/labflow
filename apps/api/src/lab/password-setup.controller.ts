import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import { SessionService } from '../auth/session.service.js';
import { AppError } from '../common/app-error.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { hashPassword, passwordProblem } from '../crypto/passwords.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { AllowInactiveTenant, TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { SetupLinkService } from './setup-links.service.js';

const token = z.string().min(40).max(200);
const CheckBody = z.object({ token }).strict();
const SetBody = z.object({ token, password: z.string().min(1).max(200) }).strict();

const mask = (email: string | null, phone: string | null): string => {
  if (email) {
    const [name, domain] = email.split('@');
    return `${name!.slice(0, 2)}***@${domain}`;
  }
  return phone ? `***${phone.slice(-4)}` : '';
};

/** A staff member opens the link a manager sent and chooses their password. Signs out their other sessions. */
@ApiTags('staff-auth')
@TenantRoute()
@AllowInactiveTenant()
@Controller('v1/auth/staff/password-setup')
export class PasswordSetupController {
  constructor(
    private readonly db: TenantDb,
    private readonly links: SetupLinkService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Public()
  @Post('check')
  @HttpCode(200)
  async check(@Body(new ZodPipe(CheckBody)) b: z.infer<typeof CheckBody>, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    await this.rateLimit.consume(`pw-setup:${tenantId}:ip:${meta.ip}`, 30, 900);
    return this.db.read(tenantId, async (db) => {
      const userId = await this.links.peek(db, b.token);
      const u = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { fullNameAr: true, email: true, phone: true, isActive: true, passwordHash: true } });
      if (!u.isActive) throw AppError.badRequest('SETUP_LINK_INVALID', 'الحساب ده موقوف. كلّم مدير المعمل.');
      return { fullNameAr: u.fullNameAr, login: mask(u.email, u.phone), firstTime: !u.passwordHash };
    });
  }

  @Public()
  @Post()
  @HttpCode(200)
  async set(@Body(new ZodPipe(SetBody)) b: z.infer<typeof SetBody>, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    await this.rateLimit.consume(`pw-setup:${tenantId}:ip:${meta.ip}`, 30, 900);
    const problem = passwordProblem(b.password);
    if (problem) throw AppError.badRequest('WEAK_PASSWORD', problem);
    const passwordHash = await hashPassword(b.password);
    const userId = await this.db.tx(tenantId, async (db) => {
      const id = await this.links.consume(db, b.token);
      const u = await db.user.findUniqueOrThrow({ where: { id }, select: { isActive: true } });
      if (!u.isActive) throw AppError.badRequest('SETUP_LINK_INVALID', 'الحساب ده موقوف. كلّم مدير المعمل.');
      await db.user.update({ where: { id }, data: { passwordHash } });
      await this.audit.record(tenantId, { actorType: 'STAFF', actorId: id, action: 'auth.password_set', entityType: 'User', entityId: id, meta }, db);
      return id;
    });
    await this.sessions.revokeAll({ kind: 'staff', tenantId }, userId);
    return { status: 'ok' };
  }
}
