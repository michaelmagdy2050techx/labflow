import type { TenantClient } from '../database/tenant-db.service.js';
import { AppError } from '../common/app-error.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';

/**
 * Branch scope of a permission for the caller: `'all'`, or the branches where it applies.
 * Used to filter lists and to refuse writes outside the caller's branches.
 */
export const scopeOf = (a: Access, permission: string): 'all' | Set<string> => {
  const s = branchesWith(a, permission);
  return s === 'all' ? 'all' : new Set(s);
};

export function assertBranchesInScope(scope: 'all' | Set<string>, branchIds: Iterable<string>): void {
  if (scope === 'all') return;
  for (const b of branchIds) if (!scope.has(b)) throw AppError.forbidden('OUT_OF_SCOPE', 'الفرع ده مش ضمن الفروع المسموحلك بيها.');
}

/**
 * No escalation: a non-owner may only grant what they hold themselves, in the same place.
 * `where`: `'global'` for a lab-wide grant, or the branches the grant will apply in.
 */
export function assertCanGrant(actor: Access, permissions: readonly string[], where: 'global' | readonly string[]): void {
  if (actor.owner) return;
  const missing = permissions.filter((k) => (where === 'global' ? !actor.global.includes(k) : where.some((b) => !can(actor, k, b))));
  if (missing.length) {
    throw new AppError(403, 'CANNOT_GRANT', 'مينفعش تدّي صلاحيات انت نفسك مش عندك.', { permissions: missing });
  }
}

/**
 * Serialises writers that count usage against one plan limit, so two parallel requests cannot both pass
 * the check (call inside the transaction, before counting).
 */
export async function lockLimit(db: TenantClient, tenantId: string, feature: string): Promise<void> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`limit:${feature}:${tenantId}`}, 0))`;
}
