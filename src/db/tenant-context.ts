import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from '../lib/errors.js';

export type CompanyRoleValue =
  | 'DEVELOPER_ADMIN'
  | 'COMPANY_OWNER'
  | 'DEPARTMENT_LEAD'
  | 'FINANCE_OFFICER'
  | 'MEMBER';

export interface TenantContext {
  companyId: string;
  userId: string;
  sessionId: string;
  role: CompanyRoleValue;
  departmentId: string | null;
  approvalLimitBase: string;
  ipAddress: string | null;
}

const tenantStorage = new AsyncLocalStorage<TenantContext>();

export function runWithTenantContext<T>(ctx: TenantContext, fn: () => T): T {
  return tenantStorage.run(ctx, fn);
}

export function getTenantContext(): TenantContext | undefined {
  return tenantStorage.getStore();
}

export function requireTenantContext(): TenantContext {
  const ctx = tenantStorage.getStore();
  if (!ctx) {
    throw new AppError('UNAUTHENTICATED', 'Tenant session context is missing');
  }
  return ctx;
}
