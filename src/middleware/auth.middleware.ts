import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { env } from '../config/env.js';
import type { BasePrismaClient } from '../db/rls-client.js';
import { runWithTenantContext, type CompanyRoleValue } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import {
  resolveAuthenticatedSession,
  type AuthenticatedContextResult,
} from '../services/auth.service.js';

export const SESSION_COOKIE_NAME = 'jl_session';

function isCookieSecure(): boolean {
  return env.NODE_ENV === 'development' ? false : env.COOKIE_SECURE;
}

export function setSessionCookie(c: Context, rawToken: string): void {
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isCookieSecure(),
    sameSite: 'Lax',
    path: '/',
    maxAge: env.SESSION_TTL_HOURS * 3600,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isCookieSecure(),
    sameSite: 'Lax',
    path: '/',
  });
}

export function extractSessionToken(c: Context): string | null {
  const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
  if (cookieToken && cookieToken.length > 0) {
    return cookieToken;
  }
  const authHeader = c.req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

export function extractClientIp(c: Context): string | null {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return c.req.header('x-real-ip') ?? null;
}

export interface AuthVariables {
  authSession: AuthenticatedContextResult;
}

export function createRequireAuthMiddleware(
  basePrisma: BasePrismaClient,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const rawToken = extractSessionToken(c);
    if (!rawToken) {
      throw new AppError('UNAUTHENTICATED', 'Authentication session cookie or token is required');
    }

    const authSession = await resolveAuthenticatedSession(basePrisma, rawToken);
    c.set('authSession', authSession);

    const ipAddress = extractClientIp(c);
    await runWithTenantContext(
      {
        companyId: authSession.company.id,
        userId: authSession.user.id,
        sessionId: authSession.session.id,
        role: authSession.membership.role,
        departmentId: authSession.membership.department_id,
        approvalLimitBase: authSession.membership.approval_limit_base,
        ipAddress,
      },
      () => next(),
    );
  };
}

export function requireRoles(
  allowedRoles: readonly CompanyRoleValue[],
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const authSession = c.get('authSession');
    if (!authSession) {
      throw new AppError('UNAUTHENTICATED', 'Authentication is required');
    }
    if (!allowedRoles.includes(authSession.membership.role)) {
      throw new AppError('FORBIDDEN', 'Insufficient role permissions for this operation');
    }
    await next();
  };
}
