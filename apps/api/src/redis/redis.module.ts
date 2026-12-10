import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';

@Injectable()
export class RedisService extends Redis implements OnModuleDestroy {
  constructor(@InjectEnv() env: Env) {
    super(env.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: false });
  }
  async onModuleDestroy(): Promise<void> {
    await this.quit();
  }
}

export const InjectRedis = (): ParameterDecorator => Inject(RedisService);

@Global()
@Module({ providers: [RedisService], exports: [RedisService] })
export class RedisModule {}
