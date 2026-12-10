import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PermissionGuard } from './permission.guard.js';
import { RbacService } from './rbac.service.js';

@Global()
@Module({
  providers: [RbacService, { provide: APP_GUARD, useClass: PermissionGuard }],
  exports: [RbacService],
})
export class RbacModule {}
