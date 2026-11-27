import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { env } from '../config/env.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { createTenantPrismaClient, type BasePrismaClient, type TenantPrismaClient } from './rls-client.js';

export interface DatabaseHandles {
  basePrisma: BasePrismaClient;
  tenantPrisma: TenantPrismaClient;
  close: () => Promise<void>;
}

export function createPgDatabase(connectionString: string = env.DATABASE_URL): DatabaseHandles {
  const pool = new pg.Pool({ connectionString });
  const adapter = new PrismaPg(pool);
  const basePrisma = new PrismaClient({ adapter });
  const tenantPrisma = createTenantPrismaClient(basePrisma);

  return {
    basePrisma,
    tenantPrisma,
    close: async () => {
      await basePrisma.$disconnect();
      await pool.end();
    },
  };
}
