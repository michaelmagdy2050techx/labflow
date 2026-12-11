import type { Request } from 'express';
import { RequestContextStore } from '../tenancy/tenant-context.js';

/**
 * Host (with port) the staff member is using, for links back to this lab. The Host header already resolved to
 * this lab; anything that does not match the resolved hostname falls back to it.
 */
export function publicHost(req: Request): string {
  const resolved = RequestContextStore.get()!.host;
  const raw = (req.headers.host ?? '').toLowerCase();
  const m = /^([a-z0-9.-]+)(:\d{1,5})?$/.exec(raw);
  return m && m[1] === resolved ? raw : resolved;
}
