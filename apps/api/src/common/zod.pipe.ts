import { PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { AppError } from './app-error.js';

/** Validates input with a Zod schema; anything that does not match returns 400 VALIDATION_ERROR. */
export class ZodPipe<T extends ZodType> implements PipeTransform<unknown, T['_output']> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): T['_output'] {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        result.error.issues[0]?.message ?? 'البيانات مش صحيحة',
        result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return result.data;
  }
}
