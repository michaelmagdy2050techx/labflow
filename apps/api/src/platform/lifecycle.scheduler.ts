import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { RedisService } from '../redis/redis.module.js';
import { SubscriptionsService } from './subscriptions.service.js';

const HOUR = 3_600_000;

/** Runs the idempotent subscription lifecycle hourly; a Redis lock keeps it to one instance at a time. */
@Injectable()
export class LifecycleScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Lifecycle');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly subs: SubscriptionsService,
    private readonly redis: RedisService,
    @InjectEnv() private readonly env: Env,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.env.RUN_SCHEDULER) return;
    this.timer = setInterval(() => void this.tick(), HOUR);
    void this.tick();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    const got = await this.redis.set('lock:subscription-lifecycle', String(process.pid), 'EX', 50 * 60, 'NX');
    if (got !== 'OK') return;
    try {
      const counts = await this.subs.runLifecycle();
      this.logger.log(`lifecycle: ${JSON.stringify(counts)}`);
    } catch (e) {
      this.logger.error(e instanceof Error ? e.stack : String(e));
    }
  }
}
