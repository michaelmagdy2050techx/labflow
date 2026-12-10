import { Global, Module } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { AuthModule } from '../auth/auth.module.js';
import { ENV } from '../config/config.module.js';
import { createMailer, Mailer } from './mailer.js';
import { EmailOtpService } from './email-otp.service.js';

@Global()
@Module({
  imports: [AuthModule],
  providers: [{ provide: Mailer, inject: [ENV], useFactory: (env: Env) => createMailer(env) }, EmailOtpService],
  exports: [Mailer, EmailOtpService],
})
export class MessagingModule {}
