import { Global, Module } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { ENV } from '../config/config.module.js';
import { SecretBox } from './secret-box.js';

@Global()
@Module({
  providers: [{ provide: SecretBox, inject: [ENV], useFactory: (env: Env) => new SecretBox(Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64')) }],
  exports: [SecretBox],
})
export class CryptoModule {}
