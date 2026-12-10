import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PlatformDb } from '../database/platform-db.service.js';
import { RedisService } from '../redis/redis.module.js';
import { Public } from '../auth/guards.js';
import { AnyHost } from '../tenancy/surface.js';

@Public()
@ApiTags('health')
@AnyHost()
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: PlatformDb,
    private readonly redis: RedisService,
  ) {}

  @Get()
  async check(): Promise<{ status: 'ok'; db: 'ok'; redis: 'ok' }> {
    await this.db.$queryRaw`SELECT 1`;
    await this.redis.ping();
    return { status: 'ok', db: 'ok', redis: 'ok' };
  }
}
