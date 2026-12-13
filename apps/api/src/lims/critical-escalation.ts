import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { Mailer } from '../messaging/mailer.js';
import { can, RbacService } from '../rbac/rbac.service.js';
import { InjectRedis, RedisService } from '../redis/redis.module.js';
import { criticalSettings, WAITING_STATUSES } from './critical.js';

const EVERY_MS = 60_000;
/** The shortest wait a lab can set; nothing younger is looked at. */
const MIN_WAIT_MS = 5 * 60_000;

/**
 * Once a minute: critical values that nobody has been told about for longer than the lab allows are sent, as a
 * plain reminder by email, to the staff who can approve results in that branch. Each value is reminded once.
 * The email names no patient, test or value; it only says how many are waiting and links to the list.
 */
@Injectable()
export class CriticalEscalation implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('CriticalEscalation');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly platformDb: PlatformDb,
    private readonly tenantDb: TenantDb,
    private readonly rbac: RbacService,
    private readonly mailer: Mailer,
    private readonly audit: AuditService,
    @InjectRedis() private readonly redis: RedisService,
    @InjectEnv() private readonly env: Env,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.env.RUN_SCHEDULER) return;
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    const got = await this.redis.set('lock:critical-escalation', String(process.pid), 'EX', 50, 'NX');
    if (got !== 'OK') return;
    try {
      const sent = await this.run();
      if (sent.length) this.logger.log(`reminders: ${JSON.stringify(sent)}`);
    } catch (e) {
      this.logger.error(e instanceof Error ? e.stack : String(e));
    }
  }

  /** One pass over all labs. Returns, per lab, how many values were reminded about and to how many people. */
  async run(now = new Date()): Promise<{ tenantId: string; results: number; recipients: number }[]> {
    // cross-tenant job: find which labs have candidates, then work inside each lab's own scope
    const candidates = await this.platformDb.result.groupBy({
      by: ['tenantId'],
      where: {
        isCritical: true, criticalNotifiedAt: null, criticalEscalatedAt: null, status: { in: [...WAITING_STATUSES] },
        enteredAt: { lt: new Date(now.getTime() - MIN_WAIT_MS) }, order: { status: { not: 'CANCELLED' } },
        tenant: { status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] } },
      },
    });
    const done: { tenantId: string; results: number; recipients: number }[] = [];
    for (const { tenantId } of candidates) {
      try {
        const r = await this.remind(tenantId, now);
        if (r) done.push({ tenantId, ...r });
      } catch (e) {
        this.logger.error(`lab ${tenantId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return done;
  }

  private async remind(tenantId: string, now: Date) {
    const plan = await this.tenantDb.read(tenantId, async (db) => {
      const settings = await criticalSettings(db);
      if (!settings.emailManagers) return null;
      const due = await db.result.findMany({
        where: {
          isCritical: true, criticalNotifiedAt: null, criticalEscalatedAt: null, status: { in: [...WAITING_STATUSES] },
          enteredAt: { lt: new Date(now.getTime() - settings.escalateAfterMinutes * 60_000) }, order: { status: { not: 'CANCELLED' } },
        },
        select: { id: true, order: { select: { branchId: true } }, specimen: { select: { receivedAtBranchId: true } } },
      });
      if (!due.length) return null;
      const staff = await db.user.findMany({ where: { isActive: true, email: { not: null } }, select: { id: true, email: true } });
      const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true } });
      return { settings, due, staff, lab: lab.nameAr };
    });
    if (!plan) return null;

    // who can approve results in at least one of the branches the values are waiting in
    const branches = [...new Set(plan.due.map((r) => r.specimen?.receivedAtBranchId ?? r.order.branchId))];
    const to: { email: string; count: number }[] = [];
    for (const u of plan.staff) {
      const a = await this.rbac.forUser(tenantId, u.id);
      const mine = branches.filter((b) => can(a, 'results.approve', b));
      if (!mine.length) continue;
      to.push({ email: u.email!, count: plan.due.filter((r) => mine.includes(r.specimen?.receivedAtBranchId ?? r.order.branchId)).length });
    }

    // mark first, so two passes can never remind twice; only values still untold are marked
    const ids = plan.due.map((r) => r.id);
    const marked = await this.tenantDb.tx(tenantId, async (db) => {
      const res = await db.result.updateMany({ where: { id: { in: ids }, criticalNotifiedAt: null, criticalEscalatedAt: null }, data: { criticalEscalatedAt: now } });
      if (res.count) {
        await this.audit.record(tenantId, { actorType: 'SYSTEM', actorId: null, action: 'result.critical_escalated', entityType: 'Result', entityId: null, metadata: { results: res.count, recipients: to.length, afterMinutes: plan.settings.escalateAfterMinutes } }, db);
      }
      return res.count;
    });
    if (!marked) return null;

    const url = await this.listUrl(tenantId);
    for (const r of to) {
      await this.mailer.send({
        to: r.email,
        subject: `${plan.lab}: نتيجة حرجة مستنية تبليغ`,
        text: [
          `في ${r.count === 1 ? 'نتيجة حرجة' : `${r.count} نتايج حرجة`} في ${plan.lab} عدّى عليها أكتر من ${plan.settings.escalateAfterMinutes} دقيقة ومحدش سجّل إنه بلّغ بيها.`,
          '',
          'افتح قايمة النتايج الحرجة وتابع مين هيكلّم الطبيب أو المريض:',
          url ?? '(افتح لوحة المعمل، صفحة النتايج الحرجة)',
          '',
          'الرسالة دي مفيهاش أسامي مرضى ولا نتايج.',
          `${this.env.PLATFORM_NAME}`,
        ].join('\n'),
      });
    }
    if (!to.length) this.logger.warn(`lab ${tenantId}: ${marked} critical value(s) waiting, nobody with an email can approve results there`);
    return { results: marked, recipients: to.length };
  }

  private async listUrl(tenantId: string): Promise<string | null> {
    const d = await this.platformDb.tenantDomain.findFirst({ where: { tenantId, status: 'VERIFIED' }, orderBy: { isPrimary: 'desc' }, select: { hostname: true } });
    if (!d) return null;
    const proto = this.env.COOKIE_SECURE ? 'https' : 'http';
    return `${proto}://${d.hostname}${this.env.PUBLIC_WEB_PORT ? `:${this.env.PUBLIC_WEB_PORT}` : ''}/critical`;
  }
}
