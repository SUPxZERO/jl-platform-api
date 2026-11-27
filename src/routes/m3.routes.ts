import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { BasePrismaClient } from '../db/rls-client.js';
import { ApiErrorSchema } from '../lib/errors.js';
import { ListQuerySchema } from '../lib/pagination.js';
import type { AuthVariables } from '../middleware/auth.middleware.js';
import { CompanyRoleSchema } from '../schemas/api.schemas.js';
import { PresignDocumentResponseSchema } from '../schemas/m1.schemas.js';
import {
  ApprovalRuleResponseSchema,
  BrandingPresignRequestSchema,
  BrandingResponseSchema,
  CheckRenewalsRequestSchema,
  CheckRenewalsResponseSchema,
  CreateActivityForProjectRequestSchema,
  CreateApprovalRuleRequestSchema,
  CreateCustomFieldDefinitionRequestSchema,
  CreateDomainSslAssetRequestSchema,
  CreateHardwareAssetRequestSchema,
  CreateItTicketRequestSchema,
  CreateProjectPhaseInputSchema,
  CreateProjectRequestSchema,
  CreateRiskItemRequestSchema,
  CreateSaasSubscriptionRequestSchema,
  CustomFieldDefinitionResponseSchema,
  CustomFieldListResponseSchema,
  DeleteResultResponseSchema,
  DomainSslAssetResponseSchema,
  HardwareAssetResponseSchema,
  InAppNotificationResponseSchema,
  ItRequestKindSchema,
  ItTicketRequestResponseSchema,
  KanbanQuerySchema,
  NumberingSequenceResponseSchema,
  PaginatedApprovalRulesSchema,
  PaginatedCustomFieldDefinitionsSchema,
  PaginatedDomainSslAssetsSchema,
  PaginatedHardwareAssetsSchema,
  PaginatedInAppNotificationsSchema,
  PaginatedItTicketRequestsSchema,
  PaginatedNumberingSequencesSchema,
  PaginatedProjectsSchema,
  PaginatedRiskItemsSchema,
  PaginatedSaasSubscriptionsSchema,
  ProjectActivityResponseSchema,
  ProjectGanttResponseSchema,
  ProjectPhaseResponseSchema,
  ProjectResponseSchema,
  ProjectsKanbanResponseSchema,
  ProvisionCompanyRequestSchema,
  ProvisionCompanyResponseSchema,
  ReorderCustomFieldsRequestSchema,
  RequestsKanbanResponseSchema,
  RiskItemResponseSchema,
  RolePolicyListResponseSchema,
  RolePolicyResponseSchema,
  RouteItTicketToFinanceRequestSchema,
  SaasSubscriptionResponseSchema,
  UpdateApprovalRuleRequestSchema,
  UpdateBrandingRequestSchema,
  UpdateCustomFieldDefinitionRequestSchema,
  UpdateDomainSslAssetRequestSchema,
  UpdateHardwareAssetRequestSchema,
  UpdateItTicketRequestSchema,
  UpdateProjectActivityRequestSchema,
  UpdateProjectPhaseRequestSchema,
  UpdateProjectRequestSchema,
  UpdateRiskItemRequestSchema,
  UpdateRolePolicyRequestSchema,
  UpdateSaasSubscriptionRequestSchema,
  UpsertNumberingSequenceRequestSchema,
} from '../schemas/m3.schemas.js';
import {
  createApprovalRule,
  deleteApprovalRule,
  listApprovalRules,
  listNumberingSequences,
  listRolePolicies,
  presignCompanyLogo,
  provisionIsolatedCompany,
  updateApprovalRule,
  updateRolePolicy,
  upsertNumberingSequence,
} from '../services/admin-studio.service.js';
import { getCurrentCompany, updateCurrentCompany } from '../services/company.service.js';
import {
  createCustomFieldDefinition,
  deleteCustomFieldDefinition,
  listCustomFieldDefinitions,
  publishCustomFieldDefinition,
  reorderCustomFieldDefinitions,
  updateCustomFieldDefinition,
} from '../services/custom-fields.service.js';
import {
  createDomainSslAsset,
  createHardwareAsset,
  createItTicketRequest,
  createSaasSubscription,
  listDomainSslAssets,
  listHardwareAssets,
  listInAppNotifications,
  listItTicketRequests,
  listSaasSubscriptions,
  markNotificationRead,
  routeItTicketToFinance,
  updateDomainSslAsset,
  updateHardwareAsset,
  updateItTicketRequest,
  updateSaasSubscription,
} from '../services/it.service.js';
import {
  createProject,
  createProjectActivity,
  createProjectPhase,
  createRiskItem,
  getProjectById,
  getProjectGantt,
  getProjectsKanban,
  getRequestsKanban,
  listProjectRisks,
  listProjects,
  updateProject,
  updateProjectActivity,
  updateProjectPhase,
  updateRiskItem,
} from '../services/projects.service.js';
import { runItRenewalAlertCheck } from '../workers/it-renewal-alerts.js';

const UuidParamSchema = z.object({ id: z.string().uuid() });
const ProjectPhaseParamSchema = z.object({ id: z.string().uuid(), phaseId: z.string().uuid() });
const ProjectActivityParamSchema = z.object({
  id: z.string().uuid(),
  activityId: z.string().uuid(),
});
const ProjectRiskParamSchema = z.object({ id: z.string().uuid(), riskId: z.string().uuid() });

async function parseOptionalJsonBody<T>(
  c: { req: { header: (name: string) => string | undefined; text: () => Promise<string> } },
  schema: z.ZodType<T>,
  fallback: T,
): Promise<T> {
  const contentType = c.req.header('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return fallback;
  }
  const raw = await c.req.text();
  if (raw.trim().length === 0) {
    return fallback;
  }
  return schema.parse(JSON.parse(raw));
}

export function registerM3Routes(
  api: OpenAPIHono<{ Variables: AuthVariables }>,
  basePrisma: BasePrismaClient,
): void {
  // ==========================================
  // 1. IT Workspace: Subscriptions, Domains/SSL, Hardware, Tickets & Renewal Alerts
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/it/subscriptions',
      tags: ['IT'],
      summary: 'List SaaS subscriptions with server pagination and filtering',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated SaaS subscriptions',
          content: { 'application/json': { schema: PaginatedSaasSubscriptionsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listSaasSubscriptions(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/it/subscriptions',
      tags: ['IT'],
      summary: 'Create a SaaS subscription',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateSaasSubscriptionRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created SaaS subscription',
          content: { 'application/json': { schema: SaasSubscriptionResponseSchema } },
        },
        400: {
          description: 'Validation error',
          content: { 'application/json': { schema: ApiErrorSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createSaasSubscription(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/it/subscriptions/{id}',
      tags: ['IT'],
      summary: 'Update a SaaS subscription',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateSaasSubscriptionRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated SaaS subscription',
          content: { 'application/json': { schema: SaasSubscriptionResponseSchema } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateSaasSubscription(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/it/domains',
      tags: ['IT'],
      summary: 'List domain & SSL assets with server pagination',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated domain & SSL assets',
          content: { 'application/json': { schema: PaginatedDomainSslAssetsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listDomainSslAssets(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/it/domains',
      tags: ['IT'],
      summary: 'Create a domain & SSL asset',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateDomainSslAssetRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created domain & SSL asset',
          content: { 'application/json': { schema: DomainSslAssetResponseSchema } },
        },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const created = await createDomainSslAsset(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/it/domains/{id}',
      tags: ['IT'],
      summary: 'Update a domain & SSL asset',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateDomainSslAssetRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated domain & SSL asset',
          content: { 'application/json': { schema: DomainSslAssetResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateDomainSslAsset(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/it/hardware',
      tags: ['IT'],
      summary: 'List IT hardware assets with assigned Employee and PO commitment links',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated hardware assets',
          content: { 'application/json': { schema: PaginatedHardwareAssetsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listHardwareAssets(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/it/hardware',
      tags: ['IT'],
      summary: 'Create a hardware asset',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateHardwareAssetRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created hardware asset',
          content: { 'application/json': { schema: HardwareAssetResponseSchema } },
        },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const created = await createHardwareAsset(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/it/hardware/{id}',
      tags: ['IT'],
      summary: 'Update hardware asset (assignment, status, warranty, PO link)',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateHardwareAssetRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated hardware asset',
          content: { 'application/json': { schema: HardwareAssetResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateHardwareAsset(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/it/tickets',
      tags: ['IT'],
      summary: 'List IT purchase and support tickets',
      request: {
        query: ListQuerySchema.extend({
          request_kind: ItRequestKindSchema.optional(),
        }),
      },
      responses: {
        200: {
          description: 'Paginated IT tickets',
          content: { 'application/json': { schema: PaginatedItTicketRequestsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listItTicketRequests(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/it/tickets',
      tags: ['IT'],
      summary: 'Create IT purchase or support ticket (optionally routing purchase to Finance)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateItTicketRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created IT ticket',
          content: { 'application/json': { schema: ItTicketRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createItTicketRequest(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/it/tickets/{id}',
      tags: ['IT'],
      summary: 'Update IT ticket',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateItTicketRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated IT ticket',
          content: { 'application/json': { schema: ItTicketRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateItTicketRequest(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/it/tickets/{id}/route-to-finance',
      tags: ['IT'],
      summary: 'Route a PURCHASE IT ticket into a Finance PaymentRequest',
      request: {
        params: UuidParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: RouteItTicketToFinanceRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'IT ticket linked to Finance PaymentRequest',
          content: { 'application/json': { schema: ItTicketRequestResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = await parseOptionalJsonBody(c, RouteItTicketToFinanceRequestSchema, {});
      const updated = await routeItTicketToFinance(basePrisma, id, body);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/it/alerts',
      tags: ['IT'],
      summary: 'List in-app IT renewal expiry notifications',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated in-app notifications',
          content: { 'application/json': { schema: PaginatedInAppNotificationsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listInAppNotifications(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/it/alerts/{id}/read',
      tags: ['IT'],
      summary: 'Mark an in-app IT alert as read',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Updated notification',
          content: { 'application/json': { schema: InAppNotificationResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await markNotificationRead(basePrisma, id);
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/it/alerts/check-renewals',
      tags: ['IT'],
      summary: 'Run 30/14/7/1-day SaaS & Domain/SSL renewal alert check without duplicate spam',
      request: {
        body: {
          required: false,
          content: { 'application/json': { schema: CheckRenewalsRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Renewal alert check result',
          content: { 'application/json': { schema: CheckRenewalsResponseSchema } },
        },
      },
    }),
    async (c) => {
      const body = await parseOptionalJsonBody(c, CheckRenewalsRequestSchema, {});
      const result = await runItRenewalAlertCheck(basePrisma, body);
      return c.json({ data: result }, 200);
    },
  );

  // ==========================================
  // 2. Kanban Endpoints (registered before /{id} parameter routes)
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/requests/kanban',
      tags: ['Requests'],
      summary: 'Get server-paginated Kanban columns for PaymentRequests',
      request: { query: KanbanQuerySchema },
      responses: {
        200: {
          description: 'Kanban columns for payment requests',
          content: { 'application/json': { schema: RequestsKanbanResponseSchema } },
        },
      },
    }),
    async (c) => {
      const result = await getRequestsKanban(basePrisma, c.req.valid('query'));
      return c.json({ data: result }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/projects/kanban',
      tags: ['Projects'],
      summary: 'Get server-paginated Kanban columns for Project WBS activities',
      request: { query: KanbanQuerySchema },
      responses: {
        200: {
          description: 'Kanban columns for project activities',
          content: { 'application/json': { schema: ProjectsKanbanResponseSchema } },
        },
      },
    }),
    async (c) => {
      const result = await getProjectsKanban(basePrisma, c.req.valid('query'));
      return c.json({ data: result }, 200);
    },
  );

  // ==========================================
  // 3. Projects, WBS Phases, Activities, Risks & Gantt
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/projects',
      tags: ['Projects'],
      summary: 'List projects with weighted progress and server pagination',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated projects',
          content: { 'application/json': { schema: PaginatedProjectsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listProjects(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/projects',
      tags: ['Projects'],
      summary: 'Create a project with optional initial WBS phases and activities',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateProjectRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created project',
          content: { 'application/json': { schema: ProjectResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createProject(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/projects/{id}',
      tags: ['Projects'],
      summary: 'Get project detail with phases, activities, risks, and weighted progress',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Project detail',
          content: { 'application/json': { schema: ProjectResponseSchema } },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const project = await getProjectById(basePrisma, id);
      return c.json({ data: project }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/projects/{id}',
      tags: ['Projects'],
      summary: 'Update project metadata',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateProjectRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated project',
          content: { 'application/json': { schema: ProjectResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateProject(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/projects/{id}/gantt',
      tags: ['Projects'],
      summary: 'Get Gantt timeline payload with baseline vs actual dates, slippage, and weighted progress',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Gantt timeline payload',
          content: { 'application/json': { schema: ProjectGanttResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const gantt = await getProjectGantt(basePrisma, id);
      return c.json({ data: gantt }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/projects/{id}/phases',
      tags: ['Projects'],
      summary: 'Add a WBS phase to a project',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: CreateProjectPhaseInputSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created phase',
          content: { 'application/json': { schema: ProjectPhaseResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const created = await createProjectPhase(basePrisma, id, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/projects/{id}/phases/{phaseId}',
      tags: ['Projects'],
      summary: 'Update a WBS phase and recalculate project weighted progress',
      request: {
        params: ProjectPhaseParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateProjectPhaseRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated phase',
          content: { 'application/json': { schema: ProjectPhaseResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id, phaseId } = c.req.valid('param');
      const updated = await updateProjectPhase(basePrisma, id, phaseId, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/projects/{id}/activities',
      tags: ['Projects'],
      summary: 'Add a WBS activity to a project phase and recalculate weighted progress',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: CreateActivityForProjectRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created activity',
          content: { 'application/json': { schema: ProjectActivityResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const created = await createProjectActivity(basePrisma, id, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/projects/{id}/activities/{activityId}',
      tags: ['Projects'],
      summary: 'Update a WBS activity (status, percent_complete, dates) and recalculate weighted progress',
      request: {
        params: ProjectActivityParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateProjectActivityRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated activity',
          content: { 'application/json': { schema: ProjectActivityResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id, activityId } = c.req.valid('param');
      const updated = await updateProjectActivity(basePrisma, id, activityId, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/projects/{id}/risks',
      tags: ['Projects'],
      summary: 'List project risk register items',
      request: {
        params: UuidParamSchema,
        query: ListQuerySchema,
      },
      responses: {
        200: {
          description: 'Paginated risk items',
          content: { 'application/json': { schema: PaginatedRiskItemsSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await listProjectRisks(basePrisma, id, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/projects/{id}/risks',
      tags: ['Projects'],
      summary: 'Create a risk item on a project',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: CreateRiskItemRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created risk item',
          content: { 'application/json': { schema: RiskItemResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const created = await createRiskItem(basePrisma, id, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/projects/{id}/risks/{riskId}',
      tags: ['Projects'],
      summary: 'Update a risk item on a project',
      request: {
        params: ProjectRiskParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateRiskItemRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated risk item',
          content: { 'application/json': { schema: RiskItemResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id, riskId } = c.req.valid('param');
      const updated = await updateRiskItem(basePrisma, id, riskId, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  // ==========================================
  // 4. Admin Configuration Studio & Isolated Company 2 Provisioning
  // ==========================================

  api.openapi(
    createRoute({
      method: 'get',
      path: '/admin/custom-fields',
      tags: ['AdminStudio'],
      summary: 'List custom field definitions with draft/publish status',
      request: {
        query: ListQuerySchema.extend({
          entity_type: z.string().trim().min(1).max(64).optional(),
        }),
      },
      responses: {
        200: {
          description: 'Paginated custom field definitions',
          content: { 'application/json': { schema: PaginatedCustomFieldDefinitionsSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listCustomFieldDefinitions(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/admin/custom-fields',
      tags: ['AdminStudio'],
      summary: 'Create a custom field definition (DRAFT or PUBLISHED)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateCustomFieldDefinitionRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created custom field definition',
          content: { 'application/json': { schema: CustomFieldDefinitionResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createCustomFieldDefinition(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/admin/custom-fields/reorder',
      tags: ['AdminStudio'],
      summary: 'Reorder custom field definitions for an entity type',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: ReorderCustomFieldsRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Reordered custom field definitions',
          content: { 'application/json': { schema: CustomFieldListResponseSchema } },
        },
      },
    }),
    async (c) => {
      const data = await reorderCustomFieldDefinitions(basePrisma, c.req.valid('json'));
      return c.json({ data }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/admin/custom-fields/{id}',
      tags: ['AdminStudio'],
      summary: 'Update a custom field definition',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateCustomFieldDefinitionRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated custom field definition',
          content: { 'application/json': { schema: CustomFieldDefinitionResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateCustomFieldDefinition(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'delete',
      path: '/admin/custom-fields/{id}',
      tags: ['AdminStudio'],
      summary: 'Delete a custom field definition',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Deleted',
          content: { 'application/json': { schema: DeleteResultResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const deleted = await deleteCustomFieldDefinition(basePrisma, id);
      return c.json({ data: deleted }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/admin/custom-fields/{id}/publish',
      tags: ['AdminStudio'],
      summary: 'Publish a custom field definition so runtime Zod enforcement activates on writes',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Published custom field definition',
          content: { 'application/json': { schema: CustomFieldDefinitionResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const published = await publishCustomFieldDefinition(basePrisma, id, true);
      return c.json({ data: published }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/admin/custom-fields/{id}/unpublish',
      tags: ['AdminStudio'],
      summary: 'Revert a custom field definition back to DRAFT',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Unpublished custom field definition',
          content: { 'application/json': { schema: CustomFieldDefinitionResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const drafted = await publishCustomFieldDefinition(basePrisma, id, false);
      return c.json({ data: drafted }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/admin/approval-rules',
      tags: ['AdminStudio'],
      summary: 'List approval rules',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated approval rules',
          content: { 'application/json': { schema: PaginatedApprovalRulesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listApprovalRules(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/admin/approval-rules',
      tags: ['AdminStudio'],
      summary: 'Create an approval rule (dept/request type/amount -> ordered approval steps)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateApprovalRuleRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created approval rule',
          content: { 'application/json': { schema: ApprovalRuleResponseSchema } },
        },
      },
    }),
    async (c) => {
      const created = await createApprovalRule(basePrisma, c.req.valid('json'));
      return c.json({ data: created }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/admin/approval-rules/{id}',
      tags: ['AdminStudio'],
      summary: 'Update an approval rule',
      request: {
        params: UuidParamSchema,
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateApprovalRuleRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated approval rule',
          content: { 'application/json': { schema: ApprovalRuleResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const updated = await updateApprovalRule(basePrisma, id, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'delete',
      path: '/admin/approval-rules/{id}',
      tags: ['AdminStudio'],
      summary: 'Delete an approval rule',
      request: { params: UuidParamSchema },
      responses: {
        200: {
          description: 'Deleted',
          content: { 'application/json': { schema: DeleteResultResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const deleted = await deleteApprovalRule(basePrisma, id);
      return c.json({ data: deleted }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/admin/numbering-sequences',
      tags: ['AdminStudio'],
      summary: 'List document numbering sequences',
      request: { query: ListQuerySchema },
      responses: {
        200: {
          description: 'Paginated numbering sequences',
          content: { 'application/json': { schema: PaginatedNumberingSequencesSchema } },
        },
      },
    }),
    async (c) => {
      const result = await listNumberingSequences(basePrisma, c.req.valid('query'));
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'put',
      path: '/admin/numbering-sequences',
      tags: ['AdminStudio'],
      summary: 'Configure or update a numbering sequence prefix and padding',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: UpsertNumberingSequenceRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Saved numbering sequence',
          content: { 'application/json': { schema: NumberingSequenceResponseSchema } },
        },
      },
    }),
    async (c) => {
      const saved = await upsertNumberingSequence(basePrisma, c.req.valid('json'));
      return c.json({ data: saved }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/admin/branding',
      tags: ['AdminStudio'],
      summary: 'Get current company branding settings',
      responses: {
        200: {
          description: 'Company branding profile',
          content: { 'application/json': { schema: BrandingResponseSchema } },
        },
      },
    }),
    async (c) => {
      const company = await getCurrentCompany(basePrisma);
      return c.json({ data: company }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/admin/branding',
      tags: ['AdminStudio'],
      summary: 'Update company branding (name, legal_name, accent_color, logo_url)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateBrandingRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated company branding',
          content: { 'application/json': { schema: BrandingResponseSchema } },
        },
      },
    }),
    async (c) => {
      const updated = await updateCurrentCompany(basePrisma, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/admin/branding/logo-presign',
      tags: ['AdminStudio'],
      summary: 'Generate R2 presigned upload/download URLs for company logo',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: BrandingPresignRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Presigned logo upload URL',
          content: { 'application/json': { schema: PresignDocumentResponseSchema } },
        },
      },
    }),
    async (c) => {
      const presigned = await presignCompanyLogo(basePrisma, c.req.valid('json'));
      return c.json({ data: presigned }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: 'get',
      path: '/admin/roles',
      tags: ['AdminStudio'],
      summary: 'List role policies and default approval limits',
      responses: {
        200: {
          description: 'Role policies',
          content: { 'application/json': { schema: RolePolicyListResponseSchema } },
        },
      },
    }),
    async (c) => {
      const policies = await listRolePolicies(basePrisma);
      return c.json({ data: policies }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'patch',
      path: '/admin/roles/{role}',
      tags: ['AdminStudio'],
      summary: 'Update role policy and approval limit',
      request: {
        params: z.object({ role: CompanyRoleSchema }),
        body: {
          required: true,
          content: { 'application/json': { schema: UpdateRolePolicyRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated role policy',
          content: { 'application/json': { schema: RolePolicyResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { role } = c.req.valid('param');
      const updated = await updateRolePolicy(basePrisma, role, c.req.valid('json'));
      return c.json({ data: updated }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: 'post',
      path: '/admin/companies',
      tags: ['AdminStudio'],
      summary: '1-click isolated Company 2 provisioning template (zero Group layer, USD/KHR, clean slate)',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: ProvisionCompanyRequestSchema } },
        },
      },
      responses: {
        201: {
          description: 'Provisioned isolated company',
          content: { 'application/json': { schema: ProvisionCompanyResponseSchema } },
        },
        403: { description: 'Forbidden', content: { 'application/json': { schema: ApiErrorSchema } } },
        409: { description: 'Conflict', content: { 'application/json': { schema: ApiErrorSchema } } },
      },
    }),
    async (c) => {
      const provisioned = await provisionIsolatedCompany(basePrisma, c.req.valid('json'));
      return c.json({ data: provisioned }, 201);
    },
  );
}
