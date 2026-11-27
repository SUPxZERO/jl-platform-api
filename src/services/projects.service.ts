import {
  Prisma,
  ProjectActivityStatus,
  ProjectStatus,
  RiskLevel,
  RiskStatus,
} from '../generated/prisma/client.js';
import { runWithTenantDb, type BasePrismaClient } from '../db/rls-client.js';
import { requireTenantContext } from '../db/tenant-context.js';
import { AppError } from '../lib/errors.js';
import { formatMoney, formatRate, toDecimal } from '../lib/money.js';
import {
  buildPaginationMeta,
  type ListQueryInput,
  type PaginatedResult,
} from '../lib/pagination.js';
import { allocateNextSequence } from './admin-studio.service.js';
import { recordAuditLog } from './audit.service.js';
import { validateCustomFieldsForEntity } from './custom-fields.service.js';
import { resolveDepartmentFilter } from './hr-employee.service.js';
import type { PaymentRequestDto } from './request.service.js';

export interface ProjectActivityDto {
  id: string;
  company_id: string;
  project_id: string;
  phase_id: string;
  name: string;
  description: string | null;
  weight: string;
  percent_complete: string;
  baseline_start: string | null;
  baseline_end: string | null;
  actual_start: string | null;
  actual_end: string | null;
  status: ProjectActivityStatus;
  sort_order: number;
  assignee_user_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: string;
  updated_at: string;
}

export interface ProjectPhaseDto {
  id: string;
  company_id: string;
  project_id: string;
  name: string;
  sort_order: number;
  weight: string;
  weighted_progress?: string;
  activities?: ProjectActivityDto[];
  created_at: string;
  updated_at: string;
}

export interface RiskItemDto {
  id: string;
  company_id: string;
  project_id: string;
  title: string;
  description: string | null;
  likelihood: RiskLevel;
  impact: RiskLevel;
  mitigation_plan: string | null;
  owner_user_id: string | null;
  due_date: string | null;
  status: RiskStatus;
  created_at: string;
  updated_at: string;
}

export interface ProjectDto {
  id: string;
  company_id: string;
  project_no: string;
  department_id: string;
  department_name?: string;
  budget_id: string | null;
  name: string;
  description: string | null;
  status: ProjectStatus;
  start_date: string | null;
  target_end_date: string | null;
  actual_end_date: string | null;
  weighted_progress: string;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  phases?: ProjectPhaseDto[];
  risks?: RiskItemDto[];
  created_at: string;
  updated_at: string;
}

function serializeActivity(row: {
  id: string;
  company_id: string;
  project_id: string;
  phase_id: string;
  name: string;
  description: string | null;
  weight: Prisma.Decimal;
  percent_complete: Prisma.Decimal;
  baseline_start: Date | null;
  baseline_end: Date | null;
  actual_start: Date | null;
  actual_end: Date | null;
  status: ProjectActivityStatus;
  sort_order: number;
  assignee_user_id: string | null;
  custom_fields: Prisma.JsonValue;
  created_at: Date;
  updated_at: Date;
}): ProjectActivityDto {
  return {
    id: row.id,
    company_id: row.company_id,
    project_id: row.project_id,
    phase_id: row.phase_id,
    name: row.name,
    description: row.description,
    weight: row.weight.toFixed(4),
    percent_complete: row.percent_complete.toFixed(2),
    baseline_start: row.baseline_start ? row.baseline_start.toISOString() : null,
    baseline_end: row.baseline_end ? row.baseline_end.toISOString() : null,
    actual_start: row.actual_start ? row.actual_start.toISOString() : null,
    actual_end: row.actual_end ? row.actual_end.toISOString() : null,
    status: row.status,
    sort_order: row.sort_order,
    assignee_user_id: row.assignee_user_id,
    custom_fields: row.custom_fields,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function serializeRisk(row: {
  id: string;
  company_id: string;
  project_id: string;
  title: string;
  description: string | null;
  likelihood: RiskLevel;
  impact: RiskLevel;
  mitigation_plan: string | null;
  owner_user_id: string | null;
  due_date: Date | null;
  status: RiskStatus;
  created_at: Date;
  updated_at: Date;
}): RiskItemDto {
  return {
    id: row.id,
    company_id: row.company_id,
    project_id: row.project_id,
    title: row.title,
    description: row.description,
    likelihood: row.likelihood,
    impact: row.impact,
    mitigation_plan: row.mitigation_plan,
    owner_user_id: row.owner_user_id,
    due_date: row.due_date ? row.due_date.toISOString() : null,
    status: row.status,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/**
 * Computes WBS Weighted Progress `Σ(weight × % complete)` normalized across
 * activities within each phase, and then across phases within the project.
 */
export function computePhaseWeightedProgress(
  activities: Array<{ weight: Prisma.Decimal; percent_complete: Prisma.Decimal }>,
): Prisma.Decimal {
  if (activities.length === 0) {
    return new Prisma.Decimal('0.00');
  }
  let totalWeight = new Prisma.Decimal(0);
  let weightedSum = new Prisma.Decimal(0);

  for (const act of activities) {
    const w = act.weight.gt(0) ? act.weight : new Prisma.Decimal(0);
    totalWeight = totalWeight.plus(w);
    weightedSum = weightedSum.plus(w.mul(act.percent_complete));
  }

  if (totalWeight.gt(0)) {
    return weightedSum.div(totalWeight).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  }

  // Fallback to simple average when all activity weights are zero
  let sumPct = new Prisma.Decimal(0);
  for (const act of activities) {
    sumPct = sumPct.plus(act.percent_complete);
  }
  return sumPct.div(activities.length).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export function computeProjectWeightedProgress(
  phases: Array<{
    weight: Prisma.Decimal;
    activities: Array<{ weight: Prisma.Decimal; percent_complete: Prisma.Decimal }>;
  }>,
): { projectProgress: Prisma.Decimal; phaseProgresses: Prisma.Decimal[] } {
  const phaseProgresses = phases.map((p) => computePhaseWeightedProgress(p.activities));

  if (phases.length === 0) {
    return { projectProgress: new Prisma.Decimal('0.00'), phaseProgresses };
  }

  let totalPhaseWeight = new Prisma.Decimal(0);
  let weightedPhaseSum = new Prisma.Decimal(0);

  for (let i = 0; i < phases.length; i += 1) {
    const p = phases[i]!;
    const pProg = phaseProgresses[i]!;
    const pw = p.weight.gt(0) ? p.weight : new Prisma.Decimal(0);
    totalPhaseWeight = totalPhaseWeight.plus(pw);
    weightedPhaseSum = weightedPhaseSum.plus(pw.mul(pProg));
  }

  if (totalPhaseWeight.gt(0)) {
    return {
      projectProgress: weightedPhaseSum
        .div(totalPhaseWeight)
        .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
      phaseProgresses,
    };
  }

  let sumPhaseProg = new Prisma.Decimal(0);
  for (const prog of phaseProgresses) {
    sumPhaseProg = sumPhaseProg.plus(prog);
  }
  return {
    projectProgress: sumPhaseProg
      .div(phaseProgresses.length)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
    phaseProgresses,
  };
}

export async function recalculateProjectProgressInTx(
  tx: Prisma.TransactionClient,
  companyId: string,
  projectId: string,
): Promise<Prisma.Decimal> {
  const phases = await tx.projectPhase.findMany({
    where: { company_id: companyId, project_id: projectId },
    include: {
      activities: {
        orderBy: { sort_order: 'asc' },
      },
    },
    orderBy: { sort_order: 'asc' },
  });

  const { projectProgress } = computeProjectWeightedProgress(phases);

  await tx.project.update({
    where: { id: projectId },
    data: { weighted_progress: projectProgress },
  });

  return projectProgress;
}

function serializeProject(row: {
  id: string;
  company_id: string;
  project_no: string;
  department_id: string;
  department?: { name: string };
  budget_id: string | null;
  name: string;
  description: string | null;
  status: ProjectStatus;
  start_date: Date | null;
  target_end_date: Date | null;
  actual_end_date: Date | null;
  weighted_progress: Prisma.Decimal;
  custom_fields: Prisma.JsonValue;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
  phases?: Array<{
    id: string;
    company_id: string;
    project_id: string;
    name: string;
    sort_order: number;
    weight: Prisma.Decimal;
    created_at: Date;
    updated_at: Date;
    activities: Array<{
      id: string;
      company_id: string;
      project_id: string;
      phase_id: string;
      name: string;
      description: string | null;
      weight: Prisma.Decimal;
      percent_complete: Prisma.Decimal;
      baseline_start: Date | null;
      baseline_end: Date | null;
      actual_start: Date | null;
      actual_end: Date | null;
      status: ProjectActivityStatus;
      sort_order: number;
      assignee_user_id: string | null;
      custom_fields: Prisma.JsonValue;
      created_at: Date;
      updated_at: Date;
    }>;
  }>;
  risks?: Array<{
    id: string;
    company_id: string;
    project_id: string;
    title: string;
    description: string | null;
    likelihood: RiskLevel;
    impact: RiskLevel;
    mitigation_plan: string | null;
    owner_user_id: string | null;
    due_date: Date | null;
    status: RiskStatus;
    created_at: Date;
    updated_at: Date;
  }>;
}): ProjectDto {
  let computedProgress = row.weighted_progress;
  let serializedPhases: ProjectPhaseDto[] | undefined;

  if (row.phases) {
    const calc = computeProjectWeightedProgress(row.phases);
    computedProgress = calc.projectProgress;
    serializedPhases = row.phases.map((p, idx) => ({
      id: p.id,
      company_id: p.company_id,
      project_id: p.project_id,
      name: p.name,
      sort_order: p.sort_order,
      weight: p.weight.toFixed(4),
      weighted_progress: calc.phaseProgresses[idx]!.toFixed(2),
      activities: p.activities.map(serializeActivity),
      created_at: p.created_at.toISOString(),
      updated_at: p.updated_at.toISOString(),
    }));
  }

  return {
    id: row.id,
    company_id: row.company_id,
    project_no: row.project_no,
    department_id: row.department_id,
    ...(row.department ? { department_name: row.department.name } : {}),
    budget_id: row.budget_id,
    name: row.name,
    description: row.description,
    status: row.status,
    start_date: row.start_date ? row.start_date.toISOString() : null,
    target_end_date: row.target_end_date ? row.target_end_date.toISOString() : null,
    actual_end_date: row.actual_end_date ? row.actual_end_date.toISOString() : null,
    weighted_progress: computedProgress.toFixed(2),
    custom_fields: row.custom_fields,
    created_by_user_id: row.created_by_user_id,
    ...(serializedPhases ? { phases: serializedPhases } : {}),
    ...(row.risks ? { risks: row.risks.map(serializeRisk) } : {}),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const PROJECT_SORT_FIELDS = new Set([
  'created_at',
  'project_no',
  'name',
  'status',
  'weighted_progress',
  'target_end_date',
]);

export async function listProjects(
  basePrisma: BasePrismaClient,
  query: ListQueryInput,
): Promise<PaginatedResult<ProjectDto>> {
  const ctx = requireTenantContext();
  const sortBy = PROJECT_SORT_FIELDS.has(query.sortBy) ? query.sortBy : 'created_at';
  const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const baseWhere: Prisma.ProjectWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.q
        ? {
            OR: [
              { project_no: { contains: query.q, mode: 'insensitive' } },
              { name: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const valid = new Set<ProjectStatus>([
      'PLANNING',
      'ACTIVE',
      'ON_HOLD',
      'COMPLETED',
      'CANCELLED',
    ]);
    const statusFilter =
      statusParam && valid.has(statusParam as ProjectStatus)
        ? (statusParam as ProjectStatus)
        : undefined;

    const filteredWhere: Prisma.ProjectWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [
      total,
      rows,
      planningCount,
      activeCount,
      onHoldCount,
      completedCount,
      cancelledCount,
      avgProg,
    ] = await Promise.all([
      tx.project.count({ where: filteredWhere }),
      tx.project.findMany({
        where: filteredWhere,
        include: { department: { select: { name: true } } },
        orderBy: { [sortBy]: sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.project.count({ where: { ...baseWhere, status: 'PLANNING' } }),
      tx.project.count({ where: { ...baseWhere, status: 'ACTIVE' } }),
      tx.project.count({ where: { ...baseWhere, status: 'ON_HOLD' } }),
      tx.project.count({ where: { ...baseWhere, status: 'COMPLETED' } }),
      tx.project.count({ where: { ...baseWhere, status: 'CANCELLED' } }),
      tx.project.aggregate({
        where: baseWhere,
        _avg: { weighted_progress: true },
      }),
    ]);

    const allCount = planningCount + activeCount + onHoldCount + completedCount + cancelledCount;

    return {
      data: rows.map(serializeProject),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: allCount,
          PLANNING: planningCount,
          ACTIVE: activeCount,
          ON_HOLD: onHoldCount,
          COMPLETED: completedCount,
          CANCELLED: cancelledCount,
        },
        aggregates: {
          averageWeightedProgress: (avgProg._avg.weighted_progress ?? new Prisma.Decimal(0)).toFixed(2),
        },
      }),
    };
  });
}

export async function getProjectById(
  basePrisma: BasePrismaClient,
  projectId: string,
): Promise<ProjectDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const row = await tx.project.findFirst({
      where: { id: projectId, company_id: ctx.companyId },
      include: {
        department: { select: { name: true } },
        phases: {
          orderBy: { sort_order: 'asc' },
          include: {
            activities: { orderBy: { sort_order: 'asc' } },
          },
        },
        risks: { orderBy: { created_at: 'desc' } },
      },
    });
    if (!row) {
      throw new AppError('NOT_FOUND', 'Project not found');
    }
    return serializeProject(row);
  });
}

export async function createProject(
  basePrisma: BasePrismaClient,
  input: {
    department_id: string;
    budget_id?: string | null;
    name: string;
    description?: string | null;
    status?: ProjectStatus;
    start_date?: string | null;
    target_end_date?: string | null;
    custom_fields?: Record<string, unknown>;
    phases?: Array<{
      name: string;
      sort_order?: number;
      weight?: string;
      activities?: Array<{
        name: string;
        description?: string | null;
        weight?: string;
        percent_complete?: string;
        baseline_start?: string | null;
        baseline_end?: string | null;
        actual_start?: string | null;
        actual_end?: string | null;
        status?: ProjectActivityStatus;
        sort_order?: number;
        assignee_user_id?: string | null;
        custom_fields?: Record<string, unknown>;
      }>;
    }>;
  },
): Promise<ProjectDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const dept = await tx.department.findFirst({
      where: { id: input.department_id, company_id: ctx.companyId },
    });
    if (!dept) {
      throw new AppError('NOT_FOUND', 'Department not found');
    }
    if (input.budget_id) {
      const budget = await tx.budget.findFirst({
        where: { id: input.budget_id, company_id: ctx.companyId },
      });
      if (!budget) {
        throw new AppError('NOT_FOUND', 'Budget not found');
      }
    }

    const validatedCustomFields = await validateCustomFieldsForEntity(
      tx,
      ctx.companyId,
      'PROJECT',
      input.custom_fields,
    );

    const existingCount = await tx.project.count({ where: { company_id: ctx.companyId } });
    const projectNo = await allocateNextSequence(
      tx,
      ctx.companyId,
      'PROJECT',
      'PRJ',
      existingCount,
    );

    const created = await tx.project.create({
      data: {
        company_id: ctx.companyId,
        project_no: projectNo,
        department_id: input.department_id,
        budget_id: input.budget_id ?? null,
        name: input.name.trim(),
        description: input.description ?? null,
        status: input.status ?? 'PLANNING',
        start_date: input.start_date ? new Date(input.start_date) : null,
        target_end_date: input.target_end_date ? new Date(input.target_end_date) : null,
        weighted_progress: new Prisma.Decimal('0.00'),
        custom_fields: validatedCustomFields as Prisma.InputJsonValue,
        created_by_user_id: ctx.userId,
      },
    });

    if (input.phases && input.phases.length > 0) {
      for (let pIdx = 0; pIdx < input.phases.length; pIdx += 1) {
        const pInput = input.phases[pIdx]!;
        const phase = await tx.projectPhase.create({
          data: {
            company_id: ctx.companyId,
            project_id: created.id,
            name: pInput.name.trim(),
            sort_order: pInput.sort_order ?? (pIdx + 1) * 10,
            weight: toDecimal(pInput.weight ?? '1').toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
          },
        });

        if (pInput.activities && pInput.activities.length > 0) {
          for (let aIdx = 0; aIdx < pInput.activities.length; aIdx += 1) {
            const aInput = pInput.activities[aIdx]!;
            const validatedActFields = await validateCustomFieldsForEntity(
              tx,
              ctx.companyId,
              'PROJECT_ACTIVITY',
              aInput.custom_fields,
            );
            await tx.projectActivity.create({
              data: {
                company_id: ctx.companyId,
                project_id: created.id,
                phase_id: phase.id,
                name: aInput.name.trim(),
                description: aInput.description ?? null,
                weight: toDecimal(aInput.weight ?? '1').toDecimalPlaces(
                  4,
                  Prisma.Decimal.ROUND_HALF_UP,
                ),
                percent_complete: toDecimal(aInput.percent_complete ?? '0').toDecimalPlaces(
                  2,
                  Prisma.Decimal.ROUND_HALF_UP,
                ),
                baseline_start: aInput.baseline_start ? new Date(aInput.baseline_start) : null,
                baseline_end: aInput.baseline_end ? new Date(aInput.baseline_end) : null,
                actual_start: aInput.actual_start ? new Date(aInput.actual_start) : null,
                actual_end: aInput.actual_end ? new Date(aInput.actual_end) : null,
                status: aInput.status ?? 'TODO',
                sort_order: aInput.sort_order ?? (aIdx + 1) * 10,
                assignee_user_id: aInput.assignee_user_id ?? null,
                custom_fields: validatedActFields as Prisma.InputJsonValue,
              },
            });
          }
        }
      }
      await recalculateProjectProgressInTx(tx, ctx.companyId, created.id);
    }

    const full = await tx.project.findFirstOrThrow({
      where: { id: created.id, company_id: ctx.companyId },
      include: {
        department: { select: { name: true } },
        phases: {
          orderBy: { sort_order: 'asc' },
          include: { activities: { orderBy: { sort_order: 'asc' } } },
        },
        risks: { orderBy: { created_at: 'desc' } },
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Project',
      entityId: full.id,
      action: 'project.create',
      afterJson: {
        project_no: full.project_no,
        name: full.name,
        weighted_progress: full.weighted_progress.toFixed(2),
      },
      ipAddress: ctx.ipAddress,
    });

    return serializeProject(full);
  });
}

export async function updateProject(
  basePrisma: BasePrismaClient,
  projectId: string,
  input: {
    department_id?: string;
    budget_id?: string | null;
    name?: string;
    description?: string | null;
    status?: ProjectStatus;
    start_date?: string | null;
    target_end_date?: string | null;
    actual_end_date?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<ProjectDto> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.project.findFirst({
      where: { id: projectId, company_id: ctx.companyId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Project not found');
    }

    const validatedCustomFields =
      input.custom_fields !== undefined
        ? await validateCustomFieldsForEntity(tx, ctx.companyId, 'PROJECT', input.custom_fields)
        : undefined;

    const updated = await tx.project.update({
      where: { id: existing.id },
      data: {
        ...(input.department_id !== undefined ? { department_id: input.department_id } : {}),
        ...(input.budget_id !== undefined ? { budget_id: input.budget_id } : {}),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.start_date !== undefined
          ? { start_date: input.start_date ? new Date(input.start_date) : null }
          : {}),
        ...(input.target_end_date !== undefined
          ? { target_end_date: input.target_end_date ? new Date(input.target_end_date) : null }
          : {}),
        ...(input.actual_end_date !== undefined
          ? { actual_end_date: input.actual_end_date ? new Date(input.actual_end_date) : null }
          : {}),
        ...(validatedCustomFields !== undefined
          ? { custom_fields: validatedCustomFields as Prisma.InputJsonValue }
          : {}),
      },
      include: {
        department: { select: { name: true } },
        phases: {
          orderBy: { sort_order: 'asc' },
          include: { activities: { orderBy: { sort_order: 'asc' } } },
        },
        risks: { orderBy: { created_at: 'desc' } },
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'Project',
      entityId: updated.id,
      action: 'project.update',
      beforeJson: { status: existing.status, name: existing.name },
      afterJson: { status: updated.status, name: updated.name },
      ipAddress: ctx.ipAddress,
    });

    return serializeProject(updated);
  });
}

// ==========================================
// Phases & Activities (with WBS Progress recalculation)
// ==========================================

export async function createProjectPhase(
  basePrisma: BasePrismaClient,
  projectId: string,
  input: { name: string; sort_order?: number; weight?: string },
): Promise<ProjectPhaseDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, company_id: ctx.companyId },
    });
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');

    const phase = await tx.projectPhase.create({
      data: {
        company_id: ctx.companyId,
        project_id: project.id,
        name: input.name.trim(),
        sort_order: input.sort_order ?? 0,
        weight: toDecimal(input.weight ?? '1').toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
      },
    });

    await recalculateProjectProgressInTx(tx, ctx.companyId, project.id);

    return {
      id: phase.id,
      company_id: phase.company_id,
      project_id: phase.project_id,
      name: phase.name,
      sort_order: phase.sort_order,
      weight: phase.weight.toFixed(4),
      weighted_progress: '0.00',
      activities: [],
      created_at: phase.created_at.toISOString(),
      updated_at: phase.updated_at.toISOString(),
    };
  });
}

export async function updateProjectPhase(
  basePrisma: BasePrismaClient,
  projectId: string,
  phaseId: string,
  input: { name?: string; sort_order?: number; weight?: string },
): Promise<ProjectPhaseDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.projectPhase.findFirst({
      where: { id: phaseId, project_id: projectId, company_id: ctx.companyId },
    });
    if (!existing) throw new AppError('NOT_FOUND', 'Project phase not found');

    const updated = await tx.projectPhase.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.sort_order !== undefined ? { sort_order: input.sort_order } : {}),
        ...(input.weight !== undefined
          ? { weight: toDecimal(input.weight).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP) }
          : {}),
      },
      include: { activities: { orderBy: { sort_order: 'asc' } } },
    });

    await recalculateProjectProgressInTx(tx, ctx.companyId, projectId);
    const phaseProg = computePhaseWeightedProgress(updated.activities);

    return {
      id: updated.id,
      company_id: updated.company_id,
      project_id: updated.project_id,
      name: updated.name,
      sort_order: updated.sort_order,
      weight: updated.weight.toFixed(4),
      weighted_progress: phaseProg.toFixed(2),
      activities: updated.activities.map(serializeActivity),
      created_at: updated.created_at.toISOString(),
      updated_at: updated.updated_at.toISOString(),
    };
  });
}

export async function createProjectActivity(
  basePrisma: BasePrismaClient,
  projectId: string,
  input: {
    phase_id: string;
    name: string;
    description?: string | null;
    weight?: string;
    percent_complete?: string;
    baseline_start?: string | null;
    baseline_end?: string | null;
    actual_start?: string | null;
    actual_end?: string | null;
    status?: ProjectActivityStatus;
    sort_order?: number;
    assignee_user_id?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<ProjectActivityDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const phase = await tx.projectPhase.findFirst({
      where: { id: input.phase_id, project_id: projectId, company_id: ctx.companyId },
    });
    if (!phase) throw new AppError('NOT_FOUND', 'Project phase not found on project');

    const validatedCustomFields = await validateCustomFieldsForEntity(
      tx,
      ctx.companyId,
      'PROJECT_ACTIVITY',
      input.custom_fields,
    );

    const created = await tx.projectActivity.create({
      data: {
        company_id: ctx.companyId,
        project_id: projectId,
        phase_id: phase.id,
        name: input.name.trim(),
        description: input.description ?? null,
        weight: toDecimal(input.weight ?? '1').toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
        percent_complete: toDecimal(input.percent_complete ?? '0').toDecimalPlaces(
          2,
          Prisma.Decimal.ROUND_HALF_UP,
        ),
        baseline_start: input.baseline_start ? new Date(input.baseline_start) : null,
        baseline_end: input.baseline_end ? new Date(input.baseline_end) : null,
        actual_start: input.actual_start ? new Date(input.actual_start) : null,
        actual_end: input.actual_end ? new Date(input.actual_end) : null,
        status: input.status ?? 'TODO',
        sort_order: input.sort_order ?? 0,
        assignee_user_id: input.assignee_user_id ?? null,
        custom_fields: validatedCustomFields as Prisma.InputJsonValue,
      },
    });

    await recalculateProjectProgressInTx(tx, ctx.companyId, projectId);

    return serializeActivity(created);
  });
}

export async function updateProjectActivity(
  basePrisma: BasePrismaClient,
  projectId: string,
  activityId: string,
  input: {
    phase_id?: string;
    name?: string;
    description?: string | null;
    weight?: string;
    percent_complete?: string;
    baseline_start?: string | null;
    baseline_end?: string | null;
    actual_start?: string | null;
    actual_end?: string | null;
    status?: ProjectActivityStatus;
    sort_order?: number;
    assignee_user_id?: string | null;
    custom_fields?: Record<string, unknown>;
  },
): Promise<ProjectActivityDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.projectActivity.findFirst({
      where: { id: activityId, project_id: projectId, company_id: ctx.companyId },
    });
    if (!existing) throw new AppError('NOT_FOUND', 'Project activity not found');

    if (input.phase_id) {
      const phase = await tx.projectPhase.findFirst({
        where: { id: input.phase_id, project_id: projectId, company_id: ctx.companyId },
      });
      if (!phase) throw new AppError('NOT_FOUND', 'Target phase not found on project');
    }

    const validatedCustomFields =
      input.custom_fields !== undefined
        ? await validateCustomFieldsForEntity(
            tx,
            ctx.companyId,
            'PROJECT_ACTIVITY',
            input.custom_fields,
          )
        : undefined;

    let nextPct =
      input.percent_complete !== undefined
        ? toDecimal(input.percent_complete).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        : existing.percent_complete;
    if (input.status === 'DONE' && input.percent_complete === undefined) {
      nextPct = new Prisma.Decimal('100.00');
    }

    const updated = await tx.projectActivity.update({
      where: { id: existing.id },
      data: {
        ...(input.phase_id !== undefined ? { phase_id: input.phase_id } : {}),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.weight !== undefined
          ? { weight: toDecimal(input.weight).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP) }
          : {}),
        percent_complete: nextPct,
        ...(input.baseline_start !== undefined
          ? { baseline_start: input.baseline_start ? new Date(input.baseline_start) : null }
          : {}),
        ...(input.baseline_end !== undefined
          ? { baseline_end: input.baseline_end ? new Date(input.baseline_end) : null }
          : {}),
        ...(input.actual_start !== undefined
          ? { actual_start: input.actual_start ? new Date(input.actual_start) : null }
          : {}),
        ...(input.actual_end !== undefined
          ? { actual_end: input.actual_end ? new Date(input.actual_end) : null }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.sort_order !== undefined ? { sort_order: input.sort_order } : {}),
        ...(input.assignee_user_id !== undefined ? { assignee_user_id: input.assignee_user_id } : {}),
        ...(validatedCustomFields !== undefined
          ? { custom_fields: validatedCustomFields as Prisma.InputJsonValue }
          : {}),
      },
    });

    await recalculateProjectProgressInTx(tx, ctx.companyId, projectId);

    return serializeActivity(updated);
  });
}

// ==========================================
// Risk Register
// ==========================================

export async function listProjectRisks(
  basePrisma: BasePrismaClient,
  projectId: string,
  query: ListQueryInput,
): Promise<PaginatedResult<RiskItemDto>> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, company_id: ctx.companyId },
      select: { id: true },
    });
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');

    const baseWhere: Prisma.RiskItemWhereInput = {
      company_id: ctx.companyId,
      project_id: projectId,
      ...(query.q ? { title: { contains: query.q, mode: 'insensitive' } } : {}),
    };

    const statusParam = (
      query.status ?? (query.tab && query.tab !== 'all' ? query.tab : undefined)
    )?.toUpperCase();
    const valid = new Set<RiskStatus>(['OPEN', 'MITIGATING', 'CLOSED']);
    const statusFilter =
      statusParam && valid.has(statusParam as RiskStatus) ? (statusParam as RiskStatus) : undefined;

    const filteredWhere: Prisma.RiskItemWhereInput = {
      ...baseWhere,
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    const [total, rows, openCount, mitigatingCount, closedCount] = await Promise.all([
      tx.riskItem.count({ where: filteredWhere }),
      tx.riskItem.findMany({
        where: filteredWhere,
        orderBy: { created_at: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      tx.riskItem.count({ where: { ...baseWhere, status: 'OPEN' } }),
      tx.riskItem.count({ where: { ...baseWhere, status: 'MITIGATING' } }),
      tx.riskItem.count({ where: { ...baseWhere, status: 'CLOSED' } }),
    ]);

    return {
      data: rows.map(serializeRisk),
      meta: buildPaginationMeta({
        total,
        page: query.page,
        pageSize: query.pageSize,
        tabCounts: {
          all: openCount + mitigatingCount + closedCount,
          OPEN: openCount,
          MITIGATING: mitigatingCount,
          CLOSED: closedCount,
        },
        aggregates: { openRisks: openCount },
      }),
    };
  });
}

export async function createRiskItem(
  basePrisma: BasePrismaClient,
  projectId: string,
  input: {
    title: string;
    description?: string | null;
    likelihood?: RiskLevel;
    impact?: RiskLevel;
    mitigation_plan?: string | null;
    owner_user_id?: string | null;
    due_date?: string | null;
    status?: RiskStatus;
  },
): Promise<RiskItemDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, company_id: ctx.companyId },
    });
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');

    const created = await tx.riskItem.create({
      data: {
        company_id: ctx.companyId,
        project_id: project.id,
        title: input.title.trim(),
        description: input.description ?? null,
        likelihood: input.likelihood ?? 'MEDIUM',
        impact: input.impact ?? 'MEDIUM',
        mitigation_plan: input.mitigation_plan ?? null,
        owner_user_id: input.owner_user_id ?? null,
        due_date: input.due_date ? new Date(input.due_date) : null,
        status: input.status ?? 'OPEN',
      },
    });

    await recordAuditLog(tx, {
      companyId: ctx.companyId,
      actorUserId: ctx.userId,
      entityType: 'RiskItem',
      entityId: created.id,
      action: 'risk_item.create',
      afterJson: { project_id: projectId, title: created.title, status: created.status },
      ipAddress: ctx.ipAddress,
    });

    return serializeRisk(created);
  });
}

export async function updateRiskItem(
  basePrisma: BasePrismaClient,
  projectId: string,
  riskId: string,
  input: {
    title?: string;
    description?: string | null;
    likelihood?: RiskLevel;
    impact?: RiskLevel;
    mitigation_plan?: string | null;
    owner_user_id?: string | null;
    due_date?: string | null;
    status?: RiskStatus;
  },
): Promise<RiskItemDto> {
  const ctx = requireTenantContext();
  return runWithTenantDb(basePrisma, async (tx) => {
    const existing = await tx.riskItem.findFirst({
      where: { id: riskId, project_id: projectId, company_id: ctx.companyId },
    });
    if (!existing) throw new AppError('NOT_FOUND', 'Risk item not found');

    const updated = await tx.riskItem.update({
      where: { id: existing.id },
      data: {
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.likelihood !== undefined ? { likelihood: input.likelihood } : {}),
        ...(input.impact !== undefined ? { impact: input.impact } : {}),
        ...(input.mitigation_plan !== undefined ? { mitigation_plan: input.mitigation_plan } : {}),
        ...(input.owner_user_id !== undefined ? { owner_user_id: input.owner_user_id } : {}),
        ...(input.due_date !== undefined
          ? { due_date: input.due_date ? new Date(input.due_date) : null }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      },
    });

    return serializeRisk(updated);
  });
}

// ==========================================
// Gantt Timeline Payload
// ==========================================

function minDateIso(dates: Array<Date | null>): string | null {
  const valid = dates.filter((d): d is Date => d !== null);
  if (valid.length === 0) return null;
  return new Date(Math.min(...valid.map((d) => d.getTime()))).toISOString();
}

function maxDateIso(dates: Array<Date | null>): string | null {
  const valid = dates.filter((d): d is Date => d !== null);
  if (valid.length === 0) return null;
  return new Date(Math.max(...valid.map((d) => d.getTime()))).toISOString();
}

function computeSlippageDays(baselineEnd: Date | null, actualEnd: Date | null): number {
  if (!baselineEnd || !actualEnd) return 0;
  return Math.round((actualEnd.getTime() - baselineEnd.getTime()) / 86_400_000);
}

export async function getProjectGantt(
  basePrisma: BasePrismaClient,
  projectId: string,
): Promise<{
  project: ProjectDto;
  weighted_progress: string;
  phases: Array<{
    id: string;
    name: string;
    sort_order: number;
    weight: string;
    weighted_progress: string;
    baseline_start: string | null;
    baseline_end: string | null;
    actual_start: string | null;
    actual_end: string | null;
    activities: Array<{
      id: string;
      phase_id: string;
      name: string;
      weight: string;
      percent_complete: string;
      status: ProjectActivityStatus;
      baseline_start: string | null;
      baseline_end: string | null;
      actual_start: string | null;
      actual_end: string | null;
      slippage_days: number;
      is_delayed: boolean;
      assignee_user_id: string | null;
    }>;
  }>;
  summary: {
    total_phases: number;
    total_activities: number;
    completed_activities: number;
    delayed_activities: number;
  };
}> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, company_id: ctx.companyId },
      include: {
        department: { select: { name: true } },
        phases: {
          orderBy: { sort_order: 'asc' },
          include: { activities: { orderBy: { sort_order: 'asc' } } },
        },
      },
    });
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');

    const { projectProgress, phaseProgresses } = computeProjectWeightedProgress(project.phases);

    let totalActivities = 0;
    let completedActivities = 0;
    let delayedActivities = 0;

    const ganttPhases = project.phases.map((phase, idx) => {
      const activities = phase.activities.map((act) => {
        totalActivities += 1;
        if (act.status === 'DONE') completedActivities += 1;
        const slippageDays = computeSlippageDays(act.baseline_end, act.actual_end);
        const isDelayed =
          slippageDays > 0 ||
          (act.status !== 'DONE' &&
            act.baseline_end !== null &&
            act.baseline_end.getTime() < Date.now());
        if (isDelayed) delayedActivities += 1;

        return {
          id: act.id,
          phase_id: act.phase_id,
          name: act.name,
          weight: act.weight.toFixed(4),
          percent_complete: act.percent_complete.toFixed(2),
          status: act.status,
          baseline_start: act.baseline_start ? act.baseline_start.toISOString() : null,
          baseline_end: act.baseline_end ? act.baseline_end.toISOString() : null,
          actual_start: act.actual_start ? act.actual_start.toISOString() : null,
          actual_end: act.actual_end ? act.actual_end.toISOString() : null,
          slippage_days: slippageDays,
          is_delayed: isDelayed,
          assignee_user_id: act.assignee_user_id,
        };
      });

      return {
        id: phase.id,
        name: phase.name,
        sort_order: phase.sort_order,
        weight: phase.weight.toFixed(4),
        weighted_progress: phaseProgresses[idx]!.toFixed(2),
        baseline_start: minDateIso(phase.activities.map((a) => a.baseline_start)),
        baseline_end: maxDateIso(phase.activities.map((a) => a.baseline_end)),
        actual_start: minDateIso(phase.activities.map((a) => a.actual_start)),
        actual_end: maxDateIso(phase.activities.map((a) => a.actual_end)),
        activities,
      };
    });

    return {
      project: serializeProject(project),
      weighted_progress: projectProgress.toFixed(2),
      phases: ganttPhases,
      summary: {
        total_phases: ganttPhases.length,
        total_activities: totalActivities,
        completed_activities: completedActivities,
        delayed_activities: delayedActivities,
      },
    };
  });
}

// ==========================================
// Server-Paginated Kanban Endpoints (Projects & Requests)
// ==========================================

const ACTIVITY_KANBAN_STATUSES: ProjectActivityStatus[] = [
  'TODO',
  'IN_PROGRESS',
  'BLOCKED',
  'DONE',
];

export async function getProjectsKanban(
  basePrisma: BasePrismaClient,
  query: {
    project_id?: string;
    dept?: string;
    q?: string;
    column?: string;
    page: number;
    pageSize: number;
  },
): Promise<{
  columns: Array<{
    status: ProjectActivityStatus;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
    items: Array<
      ProjectActivityDto & {
        project_no: string;
        project_name: string;
        phase_name: string;
      }
    >;
  }>;
}> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const requestedCols = query.column
      ? ACTIVITY_KANBAN_STATUSES.filter((s) => s === query.column!.toUpperCase())
      : ACTIVITY_KANBAN_STATUSES;
    const targetCols = requestedCols.length > 0 ? requestedCols : ACTIVITY_KANBAN_STATUSES;

    const baseWhere: Prisma.ProjectActivityWhereInput = {
      company_id: ctx.companyId,
      ...(query.project_id ? { project_id: query.project_id } : {}),
      ...(deptId ? { project: { department_id: deptId } } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const columns = await Promise.all(
      targetCols.map(async (status) => {
        const where: Prisma.ProjectActivityWhereInput = { ...baseWhere, status };
        const [total, rows] = await Promise.all([
          tx.projectActivity.count({ where }),
          tx.projectActivity.findMany({
            where,
            include: {
              project: { select: { project_no: true, name: true } },
              phase: { select: { name: true } },
            },
            orderBy: [{ sort_order: 'asc' }, { created_at: 'desc' }],
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
          }),
        ]);

        return {
          status,
          total,
          page: query.page,
          pageSize: query.pageSize,
          totalPages: total === 0 ? 0 : Math.ceil(total / query.pageSize),
          items: rows.map((row) => ({
            ...serializeActivity(row),
            project_no: row.project.project_no,
            project_name: row.project.name,
            phase_name: row.phase.name,
          })),
        };
      }),
    );

    return { columns };
  });
}

const REQUEST_KANBAN_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'COMMITTED',
  'PAID',
  'REJECTED',
] as const;

type RequestKanbanStatus = (typeof REQUEST_KANBAN_STATUSES)[number];

export async function getRequestsKanban(
  basePrisma: BasePrismaClient,
  query: {
    dept?: string;
    q?: string;
    currency?: string;
    column?: string;
    page: number;
    pageSize: number;
  },
): Promise<{
  columns: Array<{
    status: RequestKanbanStatus;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
    totalBaseAmount: string;
    items: PaymentRequestDto[];
  }>;
}> {
  const ctx = requireTenantContext();

  return runWithTenantDb(basePrisma, async (tx) => {
    const deptId = await resolveDepartmentFilter(tx, ctx.companyId, query.dept);
    const requestedCols = query.column
      ? REQUEST_KANBAN_STATUSES.filter((s) => s === query.column!.toUpperCase())
      : [...REQUEST_KANBAN_STATUSES];
    const targetCols = requestedCols.length > 0 ? requestedCols : [...REQUEST_KANBAN_STATUSES];

    const baseWhere: Prisma.PaymentRequestWhereInput = {
      company_id: ctx.companyId,
      ...(deptId ? { department_id: deptId } : {}),
      ...(query.currency ? { currency_code: query.currency.toUpperCase() } : {}),
      ...(query.q
        ? {
            OR: [
              { request_no: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const columns = await Promise.all(
      targetCols.map(async (status) => {
        const where: Prisma.PaymentRequestWhereInput = {
          ...baseWhere,
          status,
        };
        const [total, rows, sumAgg] = await Promise.all([
          tx.paymentRequest.count({ where }),
          tx.paymentRequest.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
          }),
          tx.paymentRequest.aggregate({
            where,
            _sum: { base_amount: true },
          }),
        ]);

        return {
          status,
          total,
          page: query.page,
          pageSize: query.pageSize,
          totalPages: total === 0 ? 0 : Math.ceil(total / query.pageSize),
          totalBaseAmount: formatMoney(sumAgg._sum.base_amount ?? new Prisma.Decimal(0)),
          items: rows.map((r) => ({
            id: r.id,
            company_id: r.company_id,
            request_no: r.request_no,
            department_id: r.department_id,
            budget_line_id: r.budget_line_id,
            request_type_id: r.request_type_id,
            payee_id: r.payee_id,
            requester_user_id: r.requester_user_id,
            title: r.title,
            description: r.description,
            status: r.status,
            subtotal_amount: formatMoney(r.subtotal_amount),
            tax_amount: formatMoney(r.tax_amount),
            total_amount: formatMoney(r.total_amount),
            tax_invoice_no: r.tax_invoice_no,
            tax_note: r.tax_note,
            currency_code: r.currency_code,
            exchange_rate_to_base: formatRate(r.exchange_rate_to_base),
            base_currency_code: r.base_currency_code,
            base_amount: formatMoney(r.base_amount),
            over_budget_justification: r.over_budget_justification,
            emergency_override_by_user_id: r.emergency_override_by_user_id,
            emergency_override_reason: r.emergency_override_reason,
            emergency_override_at: r.emergency_override_at
              ? r.emergency_override_at.toISOString()
              : null,
            needed_by_date: r.needed_by_date ? r.needed_by_date.toISOString() : null,
            submitted_at: r.submitted_at ? r.submitted_at.toISOString() : null,
            approved_at: r.approved_at ? r.approved_at.toISOString() : null,
            rejected_at: r.rejected_at ? r.rejected_at.toISOString() : null,
            cancelled_at: r.cancelled_at ? r.cancelled_at.toISOString() : null,
            cancel_reason: r.cancel_reason,
            custom_fields: r.custom_fields,
            created_at: r.created_at.toISOString(),
            updated_at: r.updated_at.toISOString(),
          })),
        };
      }),
    );

    return { columns };
  });
}
