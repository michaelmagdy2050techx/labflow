import { Global, Injectable, MiddlewareConsumer, Module, NestMiddleware, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { SurfaceGuard } from './surface.js';
import { RequestContextStore } from './tenant-context.js';
import { TenantResolver } from './tenant-resolver.service.js';

@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  constructor(private readonly resolver: TenantResolver) {}

  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const ctx = await this.resolver.resolve(req.headers.host);
      RequestContextStore.run(ctx, () => next());
    } catch (err) {
      next(err);
    }
  }
}

@Global()
@Module({
  providers: [TenantResolver, { provide: APP_GUARD, useClass: SurfaceGuard }],
  exports: [TenantResolver],
})
export class TenancyModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantContextMiddleware).forRoutes('*path');
  }
}
