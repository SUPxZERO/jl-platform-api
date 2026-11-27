import { z } from '@hono/zod-openapi';

export const SortDirectionSchema = z.enum(['asc', 'desc']).default('asc');

export const ListQuerySchema = z.object({
  tab: z.string().trim().min(1).max(64).optional(),
  dept: z.string().trim().min(1).max(64).optional(),
  q: z.string().trim().max(200).optional(),
  status: z.string().trim().min(1).max(64).optional(),
  currency: z.string().trim().min(1).max(16).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.string().trim().min(1).max(64).default('created_at'),
  sortDir: SortDirectionSchema,
});

export type ListQueryInput = z.infer<typeof ListQuerySchema>;

export const PaginationMetaSchema = z
  .object({
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    totalPages: z.number().int().nonnegative(),
    tabCounts: z.record(z.string(), z.number().int().nonnegative()),
    aggregates: z.record(z.string(), z.union([z.number(), z.string()])),
  })
  .openapi('PaginationMeta');

export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

export function createPaginatedEnvelopeSchema<T extends z.ZodTypeAny>(
  itemSchema: T,
  name: string,
): z.ZodObject<{
  data: z.ZodArray<T>;
  meta: typeof PaginationMetaSchema;
}> {
  return z
    .object({
      data: z.array(itemSchema),
      meta: PaginationMetaSchema,
    })
    .openapi(name);
}

export function buildPaginationMeta(params: {
  total: number;
  page: number;
  pageSize: number;
  tabCounts?: Record<string, number>;
  aggregates?: Record<string, number | string>;
}): PaginationMeta {
  const totalPages = params.total === 0 ? 0 : Math.ceil(params.total / params.pageSize);
  return {
    total: params.total,
    page: params.page,
    pageSize: params.pageSize,
    totalPages,
    tabCounts: params.tabCounts ?? {},
    aggregates: params.aggregates ?? {},
  };
}
