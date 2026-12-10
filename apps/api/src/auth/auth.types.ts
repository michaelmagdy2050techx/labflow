import type { PlatformRole } from '../generated/prisma/enums.js';

/** Token audience. Each audience is valid only on its own surface. */
export type AuthKind = 'platform' | 'staff';

export interface PlatformPrincipal {
  kind: 'platform';
  platformUserId: string;
  role: PlatformRole;
  sessionId: string;
}

export interface StaffPrincipal {
  kind: 'staff';
  tenantId: string;
  userId: string;
  sessionId: string;
  isOwner: boolean;
  mfaVerified: boolean;
  /** When this session last passed two-step verification; sensitive permissions need it within 12 h. */
  mfaVerifiedAt: Date | null;
}

export type Principal = PlatformPrincipal | StaffPrincipal;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: Principal;
    }
  }
}
