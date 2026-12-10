import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import type { AuthKind } from './auth.types.js';

const ISSUER = 'labflow';

export interface AccessClaims {
  sub: string;
  sid: string;
  kind: AuthKind;
  /** Tenant id; null for platform tokens. */
  tid: string | null;
}

/** Short-lived proof that the password step passed; only good for the MFA step. */
export interface ChallengeClaims {
  sub: string;
  kind: AuthKind;
  tid: string | null;
  jti: string;
  purpose: 'mfa_verify' | 'mfa_enroll';
}

@Injectable()
export class TokenService {
  private readonly accessKey: Uint8Array;

  constructor(@InjectEnv() private readonly env: Env) {
    this.accessKey = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
  }

  signAccess(c: AccessClaims): Promise<string> {
    return new SignJWT({ sid: c.sid, tid: c.tid })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.sub)
      .setIssuer(ISSUER)
      .setAudience(`access:${c.kind}`)
      .setIssuedAt()
      .setExpirationTime(`${this.env.JWT_ACCESS_TTL_SECONDS}s`)
      .sign(this.accessKey);
  }

  async verifyAccess(token: string, kind: AuthKind): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.accessKey, { issuer: ISSUER, audience: `access:${kind}`, algorithms: ['HS256'] });
      const tid = payload['tid'];
      if (typeof payload.sub !== 'string' || typeof payload['sid'] !== 'string') return null;
      if (tid !== null && typeof tid !== 'string') return null;
      return { sub: payload.sub, sid: payload['sid'], kind, tid };
    } catch {
      return null;
    }
  }

  signChallenge(c: Omit<ChallengeClaims, 'jti'>): Promise<string> {
    return new SignJWT({ tid: c.tid, purpose: c.purpose })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.sub)
      .setJti(randomUUID())
      .setIssuer(ISSUER)
      .setAudience(`challenge:${c.kind}`)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(this.accessKey);
  }

  async verifyChallenge(token: string, kind: AuthKind): Promise<ChallengeClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.accessKey, { issuer: ISSUER, audience: `challenge:${kind}`, algorithms: ['HS256'] });
      const purpose = payload['purpose'];
      const tid = payload['tid'];
      if (typeof payload.sub !== 'string' || typeof payload.jti !== 'string') return null;
      if (purpose !== 'mfa_verify' && purpose !== 'mfa_enroll') return null;
      if (tid !== null && typeof tid !== 'string') return null;
      return { sub: payload.sub, kind, tid, jti: payload.jti, purpose };
    } catch {
      return null;
    }
  }

  /** Refresh tokens are random (not JWTs); only an HMAC of them is stored. */
  newRefreshToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashRefreshToken(token: string): string {
    return createHmac('sha256', this.env.JWT_REFRESH_SECRET).update(token).digest('hex');
  }
}
