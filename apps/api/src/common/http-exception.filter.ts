import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from './app-error.js';

/** Every error leaves the API as { error: { code, message, details? } }. */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof AppError) {
      for (const [k, v] of Object.entries(exception.headers ?? {})) res.setHeader(k, v);
      res.status(exception.getStatus()).json({
        error: { code: exception.code, message: exception.message, details: exception.details },
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      // raised by the body parser before any handler runs, so it gets a user-facing message here
      const message = status === HttpStatus.PAYLOAD_TOO_LARGE ? 'الملف أكبر من الحجم المسموح.' : exception.message;
      res.status(status).json({
        error: { code: HttpStatus[status] ?? 'HTTP_ERROR', message },
      });
      return;
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        res.status(HttpStatus.CONFLICT).json({
          error: {
            code: 'CONFLICT',
            message: 'القيمة دي موجودة قبل كده',
            details: { fields: (exception.meta as { target?: unknown } | undefined)?.target },
          },
        });
        return;
      }
      if (exception.code === 'P2025') {
        res
          .status(HttpStatus.NOT_FOUND)
          .json({ error: { code: 'NOT_FOUND', message: 'مش موجود' } });
        return;
      }
    }

    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: { code: 'INTERNAL_ERROR', message: 'حصلت مشكلة عندنا. جرب تاني بعد شوية.' },
    });
  }
}
