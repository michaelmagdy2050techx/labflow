import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import { labClock } from '../finance/numbering.js';
import { InjectRedis, RedisService } from '../redis/redis.module.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { VisitTrackLinks } from './track-links.js';
import { patientTrack } from './tracking.js';

const TokenBody = z.object({ token: z.string().max(100) }).strict();

/**
 * The page a patient opens from the lab's "follow your visit" link. It polls, so opening it is audited once
 * per link every 10 minutes rather than on every refresh.
 */
@Public()
@ApiTags('home-collection')
@TenantRoute()
@RequireFeature('module.home_collection')
@Controller('v1/public/track')
export class PublicTrackController {
  constructor(
    private readonly db: TenantDb,
    private readonly links: VisitTrackLinks,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
    @InjectRedis() private readonly redis: RedisService,
  ) {}

  @Post()
  @HttpCode(200)
  async track(@Body(new ZodPipe(TokenBody)) b: z.output<typeof TokenBody>, @Meta() meta: RequestMeta) {
    if (meta.ip) await this.rateLimit.consume(`track-ip:${meta.ip}`, 240, 3600);
    const tenantId = RequestContextStore.tenant().id;
    return this.db.tx(tenantId, async (db) => {
      const id = await this.links.find(db, b.token);
      const { timeZone } = await labClock(db);
      const out = await patientTrack(db, id, timeZone);
      const first = await this.redis.set(`track-seen:${tenantId}:${id}`, '1', 'EX', 600, 'NX');
      if (first) await this.audit.record(tenantId, { actorType: 'ANONYMOUS', actorId: null, action: 'home_visit.track_view', entityType: 'HomeVisit', entityId: id, meta }, db);
      return out;
    });
  }
}
