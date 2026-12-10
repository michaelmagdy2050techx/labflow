import { HttpException, HttpStatus } from '@nestjs/common';

/** Error with a stable machine code the clients rely on, and a user-facing message. */
export class AppError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super({ code, message, details }, status);
  }

  static badRequest(code: string, message: string, details?: unknown): AppError {
    return new AppError(HttpStatus.BAD_REQUEST, code, message, details);
  }
  static unauthorized(code = 'UNAUTHORIZED', message = 'لازم تسجل دخول الأول'): AppError {
    return new AppError(HttpStatus.UNAUTHORIZED, code, message);
  }
  static forbidden(code = 'FORBIDDEN', message = 'مش مسموحلك تعمل ده'): AppError {
    return new AppError(HttpStatus.FORBIDDEN, code, message);
  }
  /** Also used for resources of other tenants/branches, so existence never leaks. */
  static notFound(code = 'NOT_FOUND', message = 'مش موجود'): AppError {
    return new AppError(HttpStatus.NOT_FOUND, code, message);
  }
  static conflict(code: string, message: string, details?: unknown): AppError {
    return new AppError(HttpStatus.CONFLICT, code, message, details);
  }
  static tenantUnavailable(): AppError {
    return new AppError(HttpStatus.LOCKED, 'TENANT_SUSPENDED', 'الخدمة متوقفة مؤقتاً لهذا المعمل.');
  }
  static tooManyRequests(retryAfterSeconds: number): AppError {
    return new AppError(
      HttpStatus.TOO_MANY_REQUESTS,
      'RATE_LIMITED',
      'محاولات كتير. استنى شوية وجرب تاني.',
      { retryAfterSeconds },
      { 'Retry-After': String(retryAfterSeconds) },
    );
  }
}
