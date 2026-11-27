import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';
import { getTenantContext, requireTenantContext } from './tenant-context.js';

export type BasePrismaClient = PrismaClient;

const TENANT_MODELS_BY_COMPANY_ID = new Set<string>([
  'Department',
  'CompanyMember',
  'Session',
  'Currency',
  'ExchangeRateHistory',
  'CustomFieldDefinition',
  'AuditLog',
  'Budget',
  'BudgetLine',
  'PlanItem',
  'BudgetTransfer',
  'RequestType',
  'Payee',
  'PaymentRequest',
  'ApprovalStep',
  'Commitment',
  'Installment',
  'Payment',
  'DocumentAttachment',
  'Employee',
  'PayrollBatch',
  'PayrollLine',
  'ExpenseClaim',
  'CashAdvance',
  'LeaveRequest',
  'Holiday',
  'SaasSubscription',
  'DomainSslAsset',
  'HardwareAsset',
  'ItTicketRequest',
  'InAppNotification',
  'Project',
  'ProjectPhase',
  'ProjectActivity',
  'RiskItem',
  'ApprovalRule',
  'NumberingSequence',
  'RolePolicy',
  'TelegramLink',
  'ImportJob',
  'BankStatementBatch',
  'BankStatementLine',
  'ChangeOrder',
  'SavedFilterPreset',
]);

/**
 * Models that are tenant-scoped when `company_id` is non-null (e.g. COMPANY_ARCHIVE)
 * and platform-scoped when `company_id` is null (e.g. FULL_DB_AES256).
 */
const NULLABLE_TENANT_MODELS = new Set<string>(['BackupRun']);

const READ_OPERATIONS = new Set<string>([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
]);

const MUTATE_MANY_OPERATIONS = new Set<string>(['updateMany', 'deleteMany']);
const UNIQUE_OPERATIONS = new Set<string>([
  'findUnique',
  'findUniqueOrThrow',
  'update',
  'delete',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function injectWhereCompanyId(
  where: unknown,
  fieldName: 'company_id' | 'id',
  companyId: string,
): Record<string, unknown> {
  if (!isPlainObject(where)) {
    return { [fieldName]: companyId };
  }
  const existing = where[fieldName];
  if (typeof existing === 'string' && existing !== companyId) {
    throw new AppError('FORBIDDEN', 'Cross-tenant access denied by application isolation layer');
  }
  return {
    ...where,
    [fieldName]: companyId,
  };
}

function injectCreateData(data: unknown, companyId: string): Record<string, unknown> {
  if (!isPlainObject(data)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid create payload');
  }
  const existing = data['company_id'];
  if (typeof existing === 'string' && existing !== companyId) {
    throw new AppError('FORBIDDEN', 'Cannot create record for another company');
  }
  return {
    ...data,
    company_id: companyId,
  };
}

function injectNullableWhereCompanyId(
  where: unknown,
  companyId: string,
): Record<string, unknown> {
  if (!isPlainObject(where)) {
    return { OR: [{ company_id: companyId }, { company_id: null }] };
  }
  const existing = where['company_id'];
  if (typeof existing === 'string' && existing !== companyId) {
    throw new AppError('FORBIDDEN', 'Cross-tenant access denied by application isolation layer');
  }
  if (existing === companyId || existing === null) {
    return where;
  }
  return {
    AND: [where, { OR: [{ company_id: companyId }, { company_id: null }] }],
  };
}

function injectNullableCreateData(data: unknown, companyId: string): Record<string, unknown> {
  if (!isPlainObject(data)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid create payload');
  }
  const existing = data['company_id'];
  if (existing === null) {
    return data;
  }
  if (typeof existing === 'string' && existing !== companyId) {
    throw new AppError('FORBIDDEN', 'Cannot create record for another company');
  }
  return {
    ...data,
    company_id: companyId,
  };
}

function assertRecordBelongsToCompany(
  result: unknown,
  fieldName: 'company_id' | 'id',
  companyId: string,
  operation: string,
  allowNull = false,
): unknown {
  if (!isPlainObject(result)) {
    return result;
  }
  const recordCompanyId = result[fieldName];
  if (allowNull && (recordCompanyId === null || recordCompanyId === undefined)) {
    return result;
  }
  if (typeof recordCompanyId === 'string' && recordCompanyId !== companyId) {
    if (operation === 'findUniqueOrThrow') {
      throw new AppError('NOT_FOUND', 'Resource not found');
    }
    return null;
  }
  return result;
}

/**
 * Layer 1 (Application Defence): Prisma Client Extension that automatically
 * scopes tenant models by `company_id` from AsyncLocalStorage (`TenantContext`).
 */
export const tenantIsolationExtension = Prisma.defineExtension({
  name: 'jl-tenant-isolation-layer-1',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (model === 'User') {
          return query(args);
        }

        const isCompanyModel = model === 'Company';
        const isTenantModel = TENANT_MODELS_BY_COMPANY_ID.has(model);
        const isNullableTenantModel = NULLABLE_TENANT_MODELS.has(model);
        if (!isCompanyModel && !isTenantModel && !isNullableTenantModel) {
          return query(args);
        }

        const ctx = getTenantContext();
        if (!ctx) {
          throw new AppError(
            'UNAUTHENTICATED',
            `Missing tenant context for ${model}.${operation}`,
          );
        }

        const fieldName: 'company_id' | 'id' = isCompanyModel ? 'id' : 'company_id';
        const mutableArgs: Record<string, unknown> = isPlainObject(args) ? { ...args } : {};

        if (READ_OPERATIONS.has(operation) || MUTATE_MANY_OPERATIONS.has(operation)) {
          mutableArgs['where'] = isNullableTenantModel
            ? injectNullableWhereCompanyId(mutableArgs['where'], ctx.companyId)
            : injectWhereCompanyId(mutableArgs['where'], fieldName, ctx.companyId);
          return query(mutableArgs);
        }

        if (operation === 'create' && !isCompanyModel) {
          mutableArgs['data'] = isNullableTenantModel
            ? injectNullableCreateData(mutableArgs['data'], ctx.companyId)
            : injectCreateData(mutableArgs['data'], ctx.companyId);
          return query(mutableArgs);
        }

        if (operation === 'createMany' && !isCompanyModel) {
          const rawData = mutableArgs['data'];
          const injector = isNullableTenantModel ? injectNullableCreateData : injectCreateData;
          if (Array.isArray(rawData)) {
            mutableArgs['data'] = rawData.map((row) => injector(row, ctx.companyId));
          } else {
            mutableArgs['data'] = injector(rawData, ctx.companyId);
          }
          return query(mutableArgs);
        }

        if (operation === 'upsert' && !isCompanyModel) {
          mutableArgs['create'] = isNullableTenantModel
            ? injectNullableCreateData(mutableArgs['create'], ctx.companyId)
            : injectCreateData(mutableArgs['create'], ctx.companyId);
          const result = await query(mutableArgs);
          return assertRecordBelongsToCompany(
            result,
            fieldName,
            ctx.companyId,
            operation,
            isNullableTenantModel,
          );
        }

        if (UNIQUE_OPERATIONS.has(operation)) {
          const result = await query(mutableArgs);
          return assertRecordBelongsToCompany(
            result,
            fieldName,
            ctx.companyId,
            operation,
            isNullableTenantModel,
          );
        }

        return query(mutableArgs);
      },
    },
  },
});

export type TenantPrismaClient = ReturnType<typeof createTenantPrismaClient>;

export function createTenantPrismaClient(basePrisma: BasePrismaClient) {
  return basePrisma.$extends(tenantIsolationExtension);
}

/**
 * Layer 2 (Database Defence): Executes inside a PostgreSQL transaction with
 * `SET LOCAL ROLE jl_app` (non-superuser, NOBYPASSRLS) and
 * `set_config('app.current_company_id', companyId, true)` so FORCE ROW LEVEL SECURITY
 * enforces tenant isolation even against raw SQL queries.
 */
export async function runWithTenantDb<T>(
  basePrisma: BasePrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  explicitCompanyId?: string,
): Promise<T> {
  const companyId = explicitCompanyId ?? requireTenantContext().companyId;

  return basePrisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL ROLE jl_app`;
    await tx.$executeRaw`SELECT set_config('app.current_company_id', ${companyId}, true)`;
    return fn(tx);
  });
}
