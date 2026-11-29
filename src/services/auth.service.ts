import { env } from '../config/env.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { SEED_DEFAULTS } from '../db/seed.js';
import type { CompanyRoleValue } from '../db/tenant-context.js';
import {
  generateSessionToken,
  hashToken,
  signPendingTwoFactorToken,
  verifyPassword,
  verifyPendingTwoFactorToken,
  verifyTotpCode,
} from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { recordAuditLog } from './audit.service.js';

interface AuthMembershipRow {
  membership_id: string;
  company_id: string;
  company_name: string;
  company_legal_name: string;
  company_accent_color: string;
  department_id: string | null;
  role: CompanyRoleValue;
  approval_limit_base: string;
  is_active: boolean;
}

interface AuthSessionLookupRow {
  session_id: string;
  company_id: string;
  user_id: string;
  two_factor_verified: boolean;
  expires_at: Date;
  revoked_at: Date | null;
}

export interface UserSummaryDto {
  id: string;
  email: string;
  name: string;
  totp_enabled: boolean;
  preferred_locale: string;
}

export interface CompanyDto {
  id: string;
  name: string;
  legal_name: string;
  logo_url: string | null;
  accent_color: string;
  fiscal_year_start_month: number;
  created_at: string;
  updated_at: string;
}

export interface MembershipDto {
  id: string;
  company_id: string;
  user_id: string;
  department_id: string | null;
  role: CompanyRoleValue;
  approval_limit_base: string;
  is_active: boolean;
}

export interface SessionInfoDto {
  id: string;
  company_id: string;
  user_id: string;
  two_factor_verified: boolean;
  expires_at: string;
}

export interface LoginResult {
  status: 'AUTHENTICATED' | 'TWO_FACTOR_REQUIRED';
  requiresTwoFactor: boolean;
  twoFactorToken?: string;
  rawToken?: string;
  session?: SessionInfoDto;
  user: UserSummaryDto;
  company: CompanyDto;
  membership: MembershipDto;
}

export interface AuthenticatedContextResult {
  status: 'AUTHENTICATED';
  session: SessionInfoDto;
  user: UserSummaryDto;
  company: CompanyDto;
  membership: MembershipDto;
}

function serializeCompany(company: {
  id: string;
  name: string;
  legal_name: string;
  logo_url: string | null;
  accent_color: string;
  fiscal_year_start_month: number;
  created_at: Date;
  updated_at: Date;
}): CompanyDto {
  return {
    id: company.id,
    name: company.name,
    legal_name: company.legal_name,
    logo_url: company.logo_url,
    accent_color: company.accent_color,
    fiscal_year_start_month: company.fiscal_year_start_month,
    created_at: company.created_at.toISOString(),
    updated_at: company.updated_at.toISOString(),
  };
}

function toMembershipDto(row: AuthMembershipRow, userId: string): MembershipDto {
  return {
    id: row.membership_id,
    company_id: row.company_id,
    user_id: userId,
    department_id: row.department_id,
    role: row.role,
    approval_limit_base: String(row.approval_limit_base),
    is_active: row.is_active,
  };
}

async function getUserMemberships(
  basePrisma: BasePrismaClient,
  userId: string,
): Promise<AuthMembershipRow[]> {
  return basePrisma.$queryRaw<AuthMembershipRow[]>`
    SELECT
      membership_id,
      company_id,
      company_name,
      company_legal_name,
      company_accent_color,
      department_id,
      role::text AS role,
      approval_limit_base::text AS approval_limit_base,
      is_active
    FROM auth_get_user_memberships(${userId}::uuid)
  `;
}

async function getSessionByTokenHash(
  basePrisma: BasePrismaClient,
  tokenHash: string,
): Promise<AuthSessionLookupRow | null> {
  const rows = await basePrisma.$queryRaw<AuthSessionLookupRow[]>`
    SELECT
      session_id,
      company_id,
      user_id,
      two_factor_verified,
      expires_at,
      revoked_at
    FROM auth_get_session_by_token_hash(${tokenHash})
  `;
  return rows[0] ?? null;
}

async function createSessionAndLoginResult(
  basePrisma: BasePrismaClient,
  params: {
    user: {
      id: string;
      email: string;
      name: string;
      totp_enabled: boolean;
      preferred_locale: string;
    };
    selected: AuthMembershipRow;
    auditAction: 'auth.login' | 'auth.dev_login';
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<LoginResult> {
  const { user, selected } = params;
  const company = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const found = await tx.company.findUnique({ where: { id: selected.company_id } });
      if (!found) {
        throw new AppError('NOT_FOUND', 'Company not found');
      }
      return found;
    },
    selected.company_id,
  );

  const userSummary: UserSummaryDto = {
    id: user.id,
    email: user.email,
    name: user.name,
    totp_enabled: user.totp_enabled,
    preferred_locale: user.preferred_locale,
  };
  const companyDto = serializeCompany(company);
  const membershipDto = toMembershipDto(selected, user.id);

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000);

  const session = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const created = await tx.session.create({
        data: {
          company_id: selected.company_id,
          user_id: user.id,
          token_hash: tokenHash,
          two_factor_verified: false,
          expires_at: expiresAt,
          ip_address: params.ipAddress,
          user_agent: params.userAgent,
        },
      });
      await recordAuditLog(tx, {
        companyId: selected.company_id,
        actorUserId: user.id,
        entityType: 'Session',
        entityId: created.id,
        action: params.auditAction,
        afterJson: { user_id: user.id, two_factor_verified: false },
        ipAddress: params.ipAddress,
      });
      return created;
    },
    selected.company_id,
  );

  return {
    status: 'AUTHENTICATED',
    requiresTwoFactor: false,
    rawToken,
    session: {
      id: session.id,
      company_id: session.company_id,
      user_id: session.user_id,
      two_factor_verified: session.two_factor_verified,
      expires_at: session.expires_at.toISOString(),
    },
    user: userSummary,
    company: companyDto,
    membership: membershipDto,
  };
}

export async function loginWithPassword(
  basePrisma: BasePrismaClient,
  input: {
    email: string;
    password: string;
    companyId?: string;
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<LoginResult> {
  const user = await basePrisma.user.findUnique({
    where: { email: input.email.trim().toLowerCase() },
  });
  if (!user) {
    throw new AppError('UNAUTHENTICATED', 'Invalid email or password');
  }

  const valid = await verifyPassword(input.password, user.password_hash);
  if (!valid) {
    throw new AppError('UNAUTHENTICATED', 'Invalid email or password');
  }

  const memberships = await getUserMemberships(basePrisma, user.id);
  const selected = input.companyId
    ? memberships.find((m) => m.company_id === input.companyId)
    : memberships[0];

  if (!selected) {
    throw new AppError('FORBIDDEN', 'No active membership for the requested company');
  }

  if (user.totp_enabled && user.totp_secret) {
    const company = await runWithTenantDb(
      basePrisma,
      async (tx) => {
        const found = await tx.company.findUnique({ where: { id: selected.company_id } });
        if (!found) {
          throw new AppError('NOT_FOUND', 'Company not found');
        }
        return found;
      },
      selected.company_id,
    );

    const twoFactorToken = signPendingTwoFactorToken({
      userId: user.id,
      companyId: selected.company_id,
      exp: Date.now() + 5 * 60 * 1000,
    });
    return {
      status: 'TWO_FACTOR_REQUIRED',
      requiresTwoFactor: true,
      twoFactorToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        totp_enabled: user.totp_enabled,
        preferred_locale: user.preferred_locale,
      },
      company: serializeCompany(company),
      membership: toMembershipDto(selected, user.id),
    };
  }

  return createSessionAndLoginResult(basePrisma, {
    user,
    selected,
    auditAction: 'auth.login',
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
  });
}

async function selectPreferredDevMembership(
  basePrisma: BasePrismaClient,
  candidates: AuthMembershipRow[],
): Promise<AuthMembershipRow | undefined> {
  if (candidates.length <= 1) {
    return candidates[0];
  }

  let best = candidates[0]!;
  let bestScore = -1;

  for (const candidate of candidates) {
    const requestCount = await runWithTenantDb(
      basePrisma,
      (tx) => tx.paymentRequest.count(),
      candidate.company_id,
    );
    const seedBonus = candidate.company_legal_name === SEED_DEFAULTS.companyLegalName ? 0.5 : 0;
    const score = requestCount + seedBonus;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

export async function devLogin(
  basePrisma: BasePrismaClient,
  input: {
    email?: string;
    role?: CompanyRoleValue;
    companyId?: string;
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<LoginResult> {
  if (env.NODE_ENV !== 'development') {
    throw new AppError('FORBIDDEN', 'Dev login is only available in development mode');
  }

  const matchesCriteria = (m: AuthMembershipRow): boolean => {
    if (input.companyId && m.company_id !== input.companyId) return false;
    if (input.role && m.role !== input.role) return false;
    return true;
  };

  if (input.email) {
    const user = await basePrisma.user.findUnique({
      where: { email: input.email.trim().toLowerCase() },
    });
    if (!user) {
      throw new AppError('NOT_FOUND', 'No user found for the provided email');
    }
    const memberships = await getUserMemberships(basePrisma, user.id);
    const matching = memberships.filter(matchesCriteria);
    const selected = await selectPreferredDevMembership(basePrisma, matching);
    if (!selected) {
      throw new AppError('FORBIDDEN', 'No active membership matching the requested criteria');
    }
    return createSessionAndLoginResult(basePrisma, {
      user,
      selected,
      auditAction: 'auth.dev_login',
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
  }

  const users = await basePrisma.user.findMany({
    orderBy: { created_at: 'asc' },
    take: 100,
  });

  const userMatches: Array<{
    user: (typeof users)[number];
    membership: AuthMembershipRow;
  }> = [];

  for (const user of users) {
    const memberships = await getUserMemberships(basePrisma, user.id);
    const matching = memberships.filter(matchesCriteria);
    const preferred = await selectPreferredDevMembership(basePrisma, matching);
    if (preferred) {
      userMatches.push({ user, membership: preferred });
    }
  }

  if (userMatches.length > 0) {
    const bestMembership = await selectPreferredDevMembership(
      basePrisma,
      userMatches.map((m) => m.membership),
    );
    const chosen = userMatches.find((m) => m.membership.membership_id === bestMembership?.membership_id) ?? userMatches[0]!;
    return createSessionAndLoginResult(basePrisma, {
      user: chosen.user,
      selected: chosen.membership,
      auditAction: 'auth.dev_login',
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
  }

  throw new AppError('NOT_FOUND', 'No active user membership matching the requested criteria');
}

export async function verifyTwoFactorChallenge(
  basePrisma: BasePrismaClient,
  input: {
    twoFactorToken: string;
    code: string;
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<AuthenticatedContextResult & { rawToken: string }> {
  const payload = verifyPendingTwoFactorToken(input.twoFactorToken);
  if (!payload) {
    throw new AppError('UNAUTHENTICATED', 'Two-factor challenge token is invalid or expired');
  }

  const user = await basePrisma.user.findUnique({ where: { id: payload.userId } });
  if (!user || !user.totp_enabled || !user.totp_secret) {
    throw new AppError('UNAUTHENTICATED', 'Two-factor authentication is not configured for user');
  }

  const isCodeValid = verifyTotpCode(user.totp_secret, input.code, user.email);
  if (!isCodeValid) {
    throw new AppError('UNAUTHENTICATED', 'Invalid two-factor authentication code');
  }

  const memberships = await getUserMemberships(basePrisma, user.id);
  const selected = memberships.find((m) => m.company_id === payload.companyId);
  if (!selected) {
    throw new AppError('FORBIDDEN', 'Company membership is no longer active');
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000);

  const { session, company } = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const foundCompany = await tx.company.findUnique({ where: { id: selected.company_id } });
      if (!foundCompany) {
        throw new AppError('NOT_FOUND', 'Company not found');
      }
      const createdSession = await tx.session.create({
        data: {
          company_id: selected.company_id,
          user_id: user.id,
          token_hash: tokenHash,
          two_factor_verified: true,
          expires_at: expiresAt,
          ip_address: input.ipAddress,
          user_agent: input.userAgent,
        },
      });
      await recordAuditLog(tx, {
        companyId: selected.company_id,
        actorUserId: user.id,
        entityType: 'Session',
        entityId: createdSession.id,
        action: 'auth.verify_2fa',
        afterJson: { user_id: user.id, two_factor_verified: true },
        ipAddress: input.ipAddress,
      });
      return { session: createdSession, company: foundCompany };
    },
    selected.company_id,
  );

  return {
    status: 'AUTHENTICATED',
    rawToken,
    session: {
      id: session.id,
      company_id: session.company_id,
      user_id: session.user_id,
      two_factor_verified: session.two_factor_verified,
      expires_at: session.expires_at.toISOString(),
    },
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      totp_enabled: user.totp_enabled,
      preferred_locale: user.preferred_locale,
    },
    company: serializeCompany(company),
    membership: toMembershipDto(selected, user.id),
  };
}

export async function resolveAuthenticatedSession(
  basePrisma: BasePrismaClient,
  rawToken: string,
): Promise<AuthenticatedContextResult> {
  const tokenHash = hashToken(rawToken);
  const sessionRow = await getSessionByTokenHash(basePrisma, tokenHash);

  if (
    !sessionRow ||
    sessionRow.revoked_at !== null ||
    new Date(sessionRow.expires_at).getTime() <= Date.now()
  ) {
    throw new AppError('UNAUTHENTICATED', 'Session is invalid or expired');
  }

  const user = await basePrisma.user.findUnique({ where: { id: sessionRow.user_id } });
  if (!user) {
    throw new AppError('UNAUTHENTICATED', 'Session user not found');
  }

  const memberships = await getUserMemberships(basePrisma, user.id);
  const membership = memberships.find((m) => m.company_id === sessionRow.company_id);
  if (!membership) {
    throw new AppError('FORBIDDEN', 'Company membership is inactive');
  }

  const company = await runWithTenantDb(
    basePrisma,
    async (tx) => {
      const found = await tx.company.findUnique({ where: { id: sessionRow.company_id } });
      if (!found) {
        throw new AppError('NOT_FOUND', 'Company not found');
      }
      return found;
    },
    sessionRow.company_id,
  );

  return {
    status: 'AUTHENTICATED',
    session: {
      id: sessionRow.session_id,
      company_id: sessionRow.company_id,
      user_id: sessionRow.user_id,
      two_factor_verified: sessionRow.two_factor_verified,
      expires_at: new Date(sessionRow.expires_at).toISOString(),
    },
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      totp_enabled: user.totp_enabled,
      preferred_locale: user.preferred_locale,
    },
    company: serializeCompany(company),
    membership: toMembershipDto(membership, user.id),
  };
}

export async function revokeSession(
  basePrisma: BasePrismaClient,
  rawToken: string,
  ipAddress: string | null,
): Promise<void> {
  const tokenHash = hashToken(rawToken);
  const sessionRow = await getSessionByTokenHash(basePrisma, tokenHash);
  if (!sessionRow || sessionRow.revoked_at !== null) {
    return;
  }

  await runWithTenantDb(
    basePrisma,
    async (tx) => {
      await tx.session.update({
        where: { id: sessionRow.session_id },
        data: { revoked_at: new Date() },
      });
      await recordAuditLog(tx, {
        companyId: sessionRow.company_id,
        actorUserId: sessionRow.user_id,
        entityType: 'Session',
        entityId: sessionRow.session_id,
        action: 'auth.logout',
        ipAddress,
      });
    },
    sessionRow.company_id,
  );
}
