# `jl-platform-api`

**SEPAKAM JL Multi-Company Internal Operations Platform API** (`សិប្បកម្ម JL` / `SEPAKAM JL FOOD PRODUCT INDUSTRIES CO., LTD.`).

A TypeScript REST & OpenAPI backend built with **Hono**, **Zod OpenAPI**, **Prisma**, and **PostgreSQL** with **Row-Level Security (`FORCE ROW LEVEL SECURITY`)** for multi-tenant isolation across companies.

---

## Core Capabilities

- **Multi-Company Tenant Isolation & Auth:** Session-cookie auth (`jl_session`), TOTP 2FA (`otpauth` + `qrcode`), role-based access control (`DEVELOPER_ADMIN`, `COMPANY_OWNER`, `DEPARTMENT_LEAD`, `FINANCE_OFFICER`, `MEMBER`), PostgreSQL RLS, and dev-only passwordless login (`POST /api/v1/auth/dev-login`).
- **Finance & Accounting:** Payment requests, expense approvals, department/project budgets, multi-currency (`USD`/`KHR`), bank statement reconciliation, cash-flow forecasting, and Khmer/English PDF & Excel exports (`pdf-lib`, `fontkit`, `exceljs`).
- **HR, Payroll & Schedule:** Employee directory, payroll batch generation into finance requests, claims, leave management, company holidays, and `.ics` calendar feeds.
- **IT Assets & WBS Projects:** IT asset & license renewal tracking, Work Breakdown Structure (WBS) projects with Gantt/Kanban support, and dynamic custom fields/schemas.
- **Integrations & Security:** Telegram approval workflows, bulk import wizard, full audit diff logging, company archive export (`jszip`), and AES-256 encrypted backup/restore drills.

---

## Tech Stack

- **Runtime:** Node.js `>=20`, TypeScript, `tsx`
- **Framework:** [Hono](https://hono.dev/) + `@hono/zod-openapi`
- **Database & ORM:** PostgreSQL 16 (`pg_trgm`, RLS) + Prisma 7 (`@prisma/adapter-pg`)
- **Testing & Quality:** Vitest (`@electric-sql/pglite` for isolated DB tests), ESLint, Prettier

---

## Getting Started

### 1. Prerequisites

- Node.js `>=20.0.0`
- `pnpm`
- Docker (for local PostgreSQL 16)

### 2. Environment Setup

```bash
cp .env.example .env
pnpm install
```

Key environment variables in `.env`:

| Variable | Description | Default / Example |
|---|---|---|
| `NODE_ENV` | Runtime mode (`development` / `production`) | `development` |
| `PORT` | API HTTP port | `3001` |
| `APP_URL` | API base URL | `http://localhost:3001` |
| `WEB_ORIGIN` | Allowed CORS frontend origin(s), comma-separated | `http://localhost:3000` |
| `DATABASE_URL` | App runtime PostgreSQL URL (non-superuser for RLS) | `postgresql://jl_app:jl_app_password@localhost:5432/jl_platform?schema=public` |
| `DATABASE_MIGRATE_URL` | Migration PostgreSQL URL | `postgresql://postgres:postgres@localhost:5432/jl_platform?schema=public` |
| `AUTH_SECRET` | Session/auth secret (32+ chars in production) | — |
| `COOKIE_SECURE` | Secure cookie flag (auto-disabled in `development`) | `false` |
| `SESSION_TTL_HOURS` | Session cookie lifetime in hours | `24` |
| `TOTP_ISSUER` | TOTP 2FA issuer label | `SEPAKAM JL Platform` |

### 3. Start Database & Run Migrations

```bash
docker compose up -d
pnpm db:generate
pnpm db:migrate
```

Seed the database:

```bash
# Clean-slate production-style seed
pnpm db:seed

# Or development seed with sample data & dev accounts
pnpm db:seed:dev
```

### 4. Run Development Server

```bash
pnpm dev
```

Health check: `GET http://localhost:3001/api/v1/health`

---

## Available Scripts

| Script | Description |
|---|---|
| `pnpm dev` | Start dev server with hot reload (`tsx watch src/index.ts`) |
| `pnpm build` | Compile TypeScript to `dist/` |
| `pnpm typecheck` | Run strict TypeScript typechecking (`tsconfig.typecheck.json`) |
| `pnpm lint` | Run ESLint across `src` and `tests` |
| `pnpm format` | Format code with Prettier |
| `pnpm test` | Run Vitest test suite (`m0`–`m5` API tests) |
| `pnpm openapi:export` | Export `openapi.json` schema for frontend codegen |
| `pnpm db:generate` | Generate Prisma Client |
| `pnpm db:migrate` | Deploy Prisma migrations |
| `pnpm db:seed` | Run clean-slate database seed |
| `pnpm db:seed:dev` | Run development seed (`src/db/seed-dev.ts`) |
| `pnpm backup:restore-drill` | Run backup/restore verification drill |

---

## Project Structure

```text
jl-platform-api/
├── docker/              # Postgres RLS initialization SQL
├── prisma/              # Prisma schema, migrations, and restore drill
├── src/
│   ├── config/          # Environment & app configuration
│   ├── db/              # RLS Prisma client & seed scripts
│   ├── lib/             # Error handling, pagination, shared utilities
│   ├── middleware/      # Auth, session cookies, security headers
│   ├── routes/          # OpenAPI Hono route definitions
│   ├── schemas/         # Zod request/response schemas
│   ├── services/        # Business logic (auth, finance, HR, IT, audit, backups)
│   ├── workers/         # Background/scheduled workers
│   ├── app.ts           # Hono app assembly & CORS setup
│   └── index.ts         # Server entrypoint
├── tests/               # Milestone integration tests (m0-api through m5-api)
├── docker-compose.yml   # Local Postgres 16 container
├── openapi.json         # Exported OpenAPI specification
└── railway.toml         # Railway deployment configuration
```

---

## Related Repository

- Frontend web application: [`jl-platform-web`](https://github.com/SUPxZERO/jl-platform-web)
