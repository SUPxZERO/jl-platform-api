import { z } from '@hono/zod-openapi';
import { Prisma } from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { recordAuditLog } from './audit.service.js';

export type CustomFieldType =
  | 'TEXT'
  | 'TEXTAREA'
  | 'NUMBER'
  | 'DECIMAL'
  | 'BOOLEAN'
  | 'DATE'
  | 'SELECT'
  | 'MULTI_SELECT'
  | 'EMAIL'
  | 'URL';

export interface CustomFieldDefinitionDto {
  id: string;
  company_id: string;
  entity_type: string;
  field_key: string;
  label: string;
  field_type: string;
  is_required: boolean;
  options_json: Prisma.JsonValue | null;
  validation_rules_json: Prisma.JsonValue | null;
  sort_order: number;
  version: number;
  status: 'DRAFT' | 'PUBLISHED';
  created_at: string;
  updated_at: string;
}

function serializeCustomField(row: {
  id: string;
  company_id: string;
  entity_type: string;
  field_key: string;
  label: string;
  field_type: string;
  is_required: boolean;
  options_json: Prisma.JsonValue | null;
  validation_rules_json: Prisma.JsonValue | null;
  sort_order: number;
  version: number;
  status: 'DRAFT' | 'PUBLISHED';
  created_at: Date;
  updated_at: Date;
}): CustomFieldDefinitionDto {
  return {
    id: row.id,
    company_id: row.company_id,
    entity_type: row.entity_type,
    field_key: row.field_key,
    label: row.label,
    field_type: row.field_type,
    is_required: row.is_required,
    options_json: row.options_json,
    validation_rules_json: row.validation_rules_json,
    sort_order: row.sort_order,
    version: row.version,
    status: row.status,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function requireStudioAdmin(): ReturnType<typeof requireTenantContext> {
  const ctx = requireTenantContext();
  if (ctx.role !== 'DEVELOPER_ADMIN' && ctx.role !== 'COMPANY_OWNER') {
    throw new AppError(
      'FORBIDDEN',
      'Only Company Owner or Developer Admin can manage Admin Studio schemas',
    );
  }
  return ctx;
}

interface ValidationRules {
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

function parseValidationRules(raw: Prisma.JsonValue | null): ValidationRules {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  return {
    ...(typeof obj['min'] === 'number' ? { min: obj['min'] } : {}),
    ...(typeof obj['max'] === 'number' ? { max: obj['max'] } : {}),
    ...(typeof obj['minLength'] === 'number' ? { minLength: obj['minLength'] } : {}),
    ...(typeof obj['maxLength'] === 'number' ? { maxLength: obj['maxLength'] } : {}),
    ...(typeof obj['pattern'] === 'string' ? { pattern: obj['pattern'] } : {}),
  };
}

function parseSelectOptions(raw: Prisma.JsonValue | null): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push(item.trim());
    } else if (
      item &&
      typeof item === 'object' &&
      'value' in item &&
      typeof (item as { value?: unknown }).value === 'string'
    ) {
      out.push((item as { value: string }).value);
    }
  }
  return out;
}

function buildFieldZodSchema(def: {
  field_key: string;
  label: string;
  field_type: string;
  is_required: boolean;
  options_json: Prisma.JsonValue | null;
  validation_rules_json: Prisma.JsonValue | null;
}): z.ZodTypeAny {
  const fieldType = def.field_type.toUpperCase();
  const rules = parseValidationRules(def.validation_rules_json);
  let base: z.ZodTypeAny;

  switch (fieldType) {
    case 'NUMBER':
    case 'DECIMAL': {
      let numSchema = z.coerce.number({
        message: `${def.label} (${def.field_key}) must be a valid number`,
      });
      if (rules.min !== undefined) {
        numSchema = numSchema.min(rules.min);
      }
      if (rules.max !== undefined) {
        numSchema = numSchema.max(rules.max);
      }
      base = numSchema;
      break;
    }
    case 'BOOLEAN': {
      base = z.boolean({
        message: `${def.label} (${def.field_key}) must be a boolean`,
      });
      break;
    }
    case 'DATE': {
      base = z
        .string()
        .trim()
        .refine((v) => !Number.isNaN(Date.parse(v)), `${def.label} (${def.field_key}) must be a valid date`);
      break;
    }
    case 'EMAIL': {
      base = z.string().trim().email(`${def.label} (${def.field_key}) must be a valid email`);
      break;
    }
    case 'URL': {
      base = z.string().trim().url(`${def.label} (${def.field_key}) must be a valid URL`);
      break;
    }
    case 'SELECT': {
      const options = parseSelectOptions(def.options_json);
      base =
        options.length > 0
          ? z.string().refine(
              (v) => options.includes(v),
              `${def.label} (${def.field_key}) must be one of: ${options.join(', ')}`,
            )
          : z.string().trim().min(1);
      break;
    }
    case 'MULTI_SELECT': {
      const options = parseSelectOptions(def.options_json);
      let arrSchema = z.array(z.string());
      if (options.length > 0) {
        arrSchema = arrSchema.refine(
          (vals) => vals.every((v) => options.includes(v)),
          `${def.label} (${def.field_key}) contains unsupported options`,
        );
      }
      if (def.is_required) {
        arrSchema = arrSchema.min(1, `${def.label} (${def.field_key}) requires at least one selection`);
      }
      base = arrSchema;
      break;
    }
    default: {
      let strSchema = z.string().trim();
      if (def.is_required) {
        strSchema = strSchema.min(
          rules.minLength ?? 1,
          `${def.label} (${def.field_key}) is required`,
        );
      } else if (rules.minLength !== undefined) {
        strSchema = strSchema.min(rules.minLength);
      }
      if (rules.maxLength !== undefined) {
        strSchema = strSchema.max(rules.maxLength);
      }
      if (rules.pattern) {
        try {
          const regex = new RegExp(rules.pattern);
          strSchema = strSchema.regex(regex, `${def.label} (${def.field_key}) does not match pattern`);
        } catch {
          // Ignore malformed admin regex safely
        }
      }
      base = strSchema;
      break;
    }
  }

  if (!def.is_required) {
    return base.optional().nullable();
  }
  return base;
}

/**
 * Runtime Zod enforcement of `custom_fields JSONB` against PUBLISHED `CustomFieldDefinition`
 * records for the given `company_id` and `entity_type`.
 */
export async function validateCustomFieldsForEntity(
  tx: Prisma.TransactionClient,
  companyId: string,
  entityType: string,
  customFields: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const payload = customFields ?? {};
  const publishedDefs = await tx.customFieldDefinition.findMany({
    where: {
      company_id: companyId,
      entity_type: entityType.toUpperCase(),
      status: 'PUBLISHED',
    },
    orderBy: { sort_order: 'asc' },
  });

  if (publishedDefs.length === 0) {
    return payload;
  }

  const shape: Record<string, z.ZodTypeAny> = {};
  for (const def of publishedDefs) {
    shape[def.field_key] = buildFieldZodSchema(def);
  }

  const dynamicSchema = z.object(shape).passthrough();
  const parsed = dynamicSchema.safeParse(payload);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', `Custom fields validation failed for ${entityType}`, {
      entity_type: entityType,
      issues: parsed.error.issues.map((issue) => ({
        path: `custom_fields.${issue.path.join('.')}`,
        message: issue.message,
      })),
    });
  }

  return parsed.data;
}

const CUSTOM_FIELD_SORT_FIELDS = new Set([
  'sort_order',
  'entity_type',
  'field_key',
  'label',
  'status',
  'created_at',
]);

export async function listCustomFieldDefinitions(
  basePrisma: BasePrismaClient,
  query: ListQueryInput & { entity_type?: string },
): Promise<PaginatedResult<CustomFieldDefinitionDto>> {
  const ctx = requireTenantContext();
  const sortBy = CUSTOM_FIELD_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'sort_order';
  const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const baseWhere: Prisma.CustomFieldDefinitionWhereInput = {
      company_id: ctx.companyId,
      ...(query.entity_type ? { entity_type: query.entity_type.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { field_key: { contains: query.q, mode: 'insensitive' } },
              { label: { contains: query.q, mode: 'insensitive' } },
              { entity_type: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const statusFilter =
      statusParam === 'DRAFT' || statusParam === 'PUBLISHED' ? statusParam : undefined;

    const filteredWhere: Prisma.CustomFieldDefinitionWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, draftCount, publishedCount] = await Promise.all([
      tx.customFieldDefinition.count({ where: filteredWhere }),
      tx.customFieldDefinition.findMany({
        where: filteredWhere,
        orderBy: [{ [sortBy]: sortDir }, { sort_order: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.customFieldDefinition.count({ where: { ...baseWhere, status: 'DRAFT' } }),
      tx.customFieldDefinition.count({ where: { ...baseWhere, status: 'PUBLISHED' } }),
    ]);

    return {
      data: rows.map(serializeCustomField),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: draftCount + publishedCount,
          DRAFT: draftCount,
          PUBLISHED: publishedCount,
        },
        aggregates: {
          draftCount,
          publishedCount,
        },
      }),
    };
  });
}

export async function createCustomFieldDefinition(
  basePrisma: BasePrismaClient,
  input: {
    entity_type: string;
    field_key: string;
    label: string;
    field_type: string;
    is_required?: boolean;
    options_json?: unknown;
    validation_rules_json?: unknown;
    sort_order?: number;
    status?: 'DRAFT' | 'PUBLISHED';
  },
): Promise<CustomFieldDefinitionDto> {
  const ctx = requireStudioAdmin();
  const entityType = input.entity_type.trim().toUpperCase();
  const fieldKey = input.field_key.trim();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.customFieldDefinition.findFirst({
      where: { company_id: ctx.companyId, entity_type: entityType, field_key: fieldKey },
    });
    if (existing) {
      throw new AppError(
        'CONFLICT',
        `Custom field '${fieldKey}' already exists on '${entityType}'`,
      );
    }

    const created = await tx.customFieldDefinition.create({
      data: {
        company_id: ctx.companyId,
        entity_type: entityType,
        field_key: fieldKey,
        label: input.label.trim(),
        field_type: input.field_type.trim().toUpperCase(),
        is_required: input.is_required ?? false,
        options_json:
          input.options_json !== undefined
            ? (input.options_json as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        validation_rules_json:
          input.validation_rules_json !== undefined
            ? (input.validation_rules_json as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        sort_order: input.sort_order ?? 0,
        status: input.status ?? 'DRAFT',
        version: 1,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CustomFieldDefinition',
      entityId: created.id,
      action: 'custom_field.create',
      afterJson: {
        entity_type: created.entity_type,
        field_key: created.field_key,
        field_type: created.field_type,
        status: created.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCustomField(created);
  });
}

export async function updateCustomFieldDefinition(
  basePrisma: BasePrismaClient,
  fieldId: string,
  input: {
    label?: string;
    field_type?: string;
    is_required?: boolean;
    options_json?: unknown;
    validation_rules_json?: unknown;
    sort_order?: number;
    status?: 'DRAFT' | 'PUBLISHED';
  },
): Promise<CustomFieldDefinitionDto> {
  const ctx = requireStudioAdmin();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.customFieldDefinition.findFirst({
      where: { id: fieldId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Custom field definition not found');
    }

    const updated = await tx.customFieldDefinition.update({
      where: { id: existing.id },
      data: {
        ...(input.label !== undefined ? { label: input.label.trim() } : {}),
        ...(input.field_type !== undefined
          ? { field_type: input.field_type.trim().toUpperCase() }
          : {}),
        ...(input.is_required !== undefined ? { is_required: input.is_required } : {}),
        ...(input.options_json !== undefined
          ? {
              options_json:
                input.options_json === null
                  ? Prisma.JsonNull
                  : (input.options_json as Prisma.InputJsonValue),
            }
          : {}),
        ...(input.validation_rules_json !== undefined
          ? {
              validation_rules_json:
                input.validation_rules_json === null
                  ? Prisma.JsonNull
                  : (input.validation_rules_json as Prisma.InputJsonValue),
            }
          : {}),
        ...(input.sort_order !== undefined ? { sort_order: input.sort_order } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CustomFieldDefinition',
      entityId: updated.id,
      action: 'custom_field.update',
      beforeJson: {
        label: existing.label,
        is_required: existing.is_required,
        status: existing.status,
      },
      afterJson: {
        label: updated.label,
        is_required: updated.is_required,
        status: updated.status,
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeCustomField(updated);
  });
}

export async function publishCustomFieldDefinition(
  basePrisma: BasePrismaClient,
  fieldId: string,
  publish: boolean,
): Promise<CustomFieldDefinitionDto> {
  const ctx = requireStudioAdmin();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.customFieldDefinition.findFirst({
      where: { id: fieldId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Custom field definition not found');
    }

    const updated = await tx.customFieldDefinition.update({
      where: { id: existing.id },
      data: {
        status: publish ? 'PUBLISHED' : 'DRAFT',
        version: publish ? existing.version + 1 : existing.version,
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CustomFieldDefinition',
      entityId: updated.id,
      action: publish ? 'custom_field.publish' : 'custom_field.unpublish',
      beforeJson: { status: existing.status, version: existing.version },
      afterJson: { status: updated.status, version: updated.version },
      ipAddress: ctx.ipAddress,
    });

    return serializeCustomField(updated);
  });
}

export async function reorderCustomFieldDefinitions(
  basePrisma: BasePrismaClient,
  input: { entity_type: string; ordered_ids: string[] },
): Promise<CustomFieldDefinitionDto[]> {
  const ctx = requireStudioAdmin();
  const entityType = input.entity_type.trim().toUpperCase();

  return runWithTenantDb(basePrisma, async (tx) => {
    const fields = await tx.customFieldDefinition.findMany({
      where: {
        company_id: ctx.companyId,
        entity_type: entityType,
        id: { in: input.ordered_ids },
      },
    });
    const byId = new Map(fields.map((f) => [f.id, f]));

    for (let i = 0; i < input.ordered_ids.length; i += 1) {
      const id = input.ordered_ids[i]!;
      if (!byId.has(id)) {
        throw new AppError('NOT_FOUND', `Custom field '${id}' not found on '${entityType}'`);
      }
      await tx.customFieldDefinition.update({
        where: { id },
        data: { sort_order: (i + 1) * 10 },
      });
    }

    const updatedRows = await tx.customFieldDefinition.findMany({
      where: { company_id: ctx.companyId, entity_type: entityType },
      orderBy: { sort_order: 'asc' },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CustomFieldDefinition',
      entityId: `${ctx.companyId}:${entityType}`,
      action: 'custom_field.reorder',
      afterJson: { entity_type: entityType, ordered_ids: input.ordered_ids },
      ipAddress: ctx.ipAddress,
    });

    return updatedRows.map(serializeCustomField);
  });
}

export async function deleteCustomFieldDefinition(
  basePrisma: BasePrismaClient,
  fieldId: string,
): Promise<{ deleted: true; id: string }> {
  const ctx = requireStudioAdmin();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.customFieldDefinition.findFirst({
      where: { id: fieldId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Custom field definition not found');
    }

    await tx.customFieldDefinition.delete({ where: { id: existing.id } });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'CustomFieldDefinition',
      entityId: existing.id,
      action: 'custom_field.delete',
      beforeJson: {
        entity_type: existing.entity_type,
        field_key: existing.field_key,
      },
      ipAddress: ctx.ipAddress,
    });

    return { deleted: true, id: existing.id };
  });
}
