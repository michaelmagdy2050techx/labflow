import { Injectable } from '@nestjs/common';
import { InjectRedis, RedisService } from '../redis/redis.module.js';
import { AppError } from './app-error.js';

/** Fixed-window rate limiting in Redis, on any key (identifier, IP, tenant), not only the IP. */
@Injectable()
export class RateLimitService {
  constructor(@InjectRedis() private readonly redis: RedisService) {}

  async consume(key: string, limit: number, windowSeconds: number): Promise<void> {
    const redisKey = `rl:${key}`;
    const results = await this.redis
      .multi()
      .incr(redisKey)
      .expire(redisKey, windowSeconds, 'NX')
      .ttl(redisKey)
      .exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    const ttl = Number(results?.[2]?.[1] ?? windowSeconds);
    if (count > limit) throw AppError.tooManyRequests(Math.max(ttl, 1));
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(`rl:${key}`);
  }
}
