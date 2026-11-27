import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { PrismaPGlite } from 'pglite-prisma-adapter';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTenantPrismaClient,
  type BasePrismaClient,
  type TenantPrismaClient,
} from '../../src/db/rls-client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATHS = [
  resolve(__dirname, '../../prisma/migrations/0001_m0_foundations/migration.sql'),
  resolve(__dirname, '../../prisma/migrations/0002_m1_core_finance/migration.sql'),
  resolve(__dirname, '../../prisma/migrations/0003_m2_hr_schedule/migration.sql'),
  resolve(__dirname, '../../prisma/migrations/0004_m3_it_ops_studio/migration.sql'),
  resolve(__dirname, '../../prisma/migrations/0005_m4_controls_integrations/migration.sql'),
  resolve(__dirname, '../../prisma/migrations/0006_m5_hardening_backups/migration.sql'),
];

export interface TestDbContext {
  pglite: PGlite;
  basePrisma: BasePrismaClient;
  tenantPrisma: TenantPrismaClient;
  close: () => Promise<void>;
}

export async function createPgliteTestDb(): Promise<TestDbContext> {
  const pglite = new PGlite({
    extensions: { pg_trgm },
  });
  await pglite.waitReady;

  for (const migrationPath of MIGRATION_PATHS) {
    const migrationSql = await readFile(migrationPath, 'utf8');
    await pglite.exec(migrationSql);
  }

  const adapter = new PrismaPGlite(pglite);
  const basePrisma = new PrismaClient({ adapter });
  const tenantPrisma = createTenantPrismaClient(basePrisma);

  return {
    pglite,
    basePrisma,
    tenantPrisma,
    close: async () => {
      await basePrisma.$disconnect();
      await pglite.close();
    },
  };
}
