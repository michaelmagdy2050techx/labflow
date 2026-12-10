import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.module.js';
import { AppError } from './app-error.js';

const KEY = /^[A-Za-z0-9_-]{8,80}$/;
const DONE_TTL = 24 * 3600;
const PENDING_TTL = 120;

/**
 * `Idempotency-Key` for money and order creation (docs/08 §1): the same key from the same staff member
 * returns the first result instead of acting twice (double click, retry after a dropped connection).
 * A key reused with a different request body is refused. Without a key the action simply runs.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly redis: RedisService) {}

  async run<T>(scope: string, key: string | undefined, body: unknown, fn: () => Promise<T>): Promise<T> {
    if (key === undefined || key === '') return fn();
    if (!KEY.test(key)) throw AppError.badRequest('IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key لازم يكون من 8 لـ 80 حرف إنجليزي أو رقم.');
    const rkey = `idem:${scope}:${key}`;
    const fp = createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');
    const claimed = await this.redis.set(rkey, JSON.stringify({ state: 'pending', fp }), 'EX', PENDING_TTL, 'NX');
    if (!claimed) {
      const prev = JSON.parse((await this.redis.get(rkey)) ?? 'null') as { state: string; fp: string; body?: T } | null;
      if (!prev) return this.run(scope, key, body, fn);
      if (prev.fp !== fp) throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'نفس المفتاح اتبعت قبل كده مع بيانات مختلفة.');
      if (prev.state === 'pending') throw AppError.conflict('REQUEST_IN_PROGRESS', 'الطلب ده لسه بيتنفذ. استنى ثانية وحدّث الصفحة.');
      return prev.body as T;
    }
    try {
      const result = await fn();
      await this.redis.set(rkey, JSON.stringify({ state: 'done', fp, body: result }), 'EX', DONE_TTL);
      return result;
    } catch (e) {
      await this.redis.del(rkey);
      throw e;
    }
  }
}
