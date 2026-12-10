import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CsrfController, CsrfGuard } from '../common/csrf.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { AuthGuard } from './guards.js';
import { MfaService } from './mfa.service.js';
import { PlatformAuthController } from './platform-auth.controller.js';
import { SessionService } from './session.service.js';
import { StaffAuthController } from './staff-auth.controller.js';
import { TokenService } from './token.service.js';

@Module({
  controllers: [CsrfController, PlatformAuthController, StaffAuthController],
  providers: [
    TokenService,
    SessionService,
    MfaService,
    RateLimitService,
    // order matters: surface (TenancyModule) → CSRF → authentication
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [TokenService, SessionService, RateLimitService],
})
export class AuthModule {}
