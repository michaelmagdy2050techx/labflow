import { z } from 'zod';

/** `?page=1&pageSize=50` (max 200), docs/08 §1. */
export const PageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
