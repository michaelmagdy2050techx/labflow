import { Global, Module } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { ENV } from '../config/config.module.js';
import { FileCipher, SecretBox } from './secret-box.js';

@Global()
@Module({
  providers: [
    { provide: SecretBox, inject: [ENV], useFactory: (env: Env) => new SecretBox(Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64')) },
    { provide: FileCipher, inject: [ENV], useFactory: (env: Env) => new FileCipher(Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64')) },
  ],
  exports: [SecretBox, FileCipher],
})
export class CryptoModule {}
