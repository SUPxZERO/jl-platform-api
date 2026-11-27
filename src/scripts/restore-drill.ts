import { pathToFileURL } from 'node:url';
import { env } from '../config/env.js';
import { createPgDatabase } from '../db/client.js';
import {
  createDatabaseBackupDump,
  decryptBackupPayload,
  encryptBackupPayload,
  restoreSqlIntoFreshSchema,
} from '../services/backup-crypto.service.js';
import { getObjectBuffer } from '../services/storage.service.js';

export async function executeCliRestoreDrill(args: string[] = process.argv.slice(2)): Promise<void> {
  const backupIdFlagIdx = args.indexOf('--backup-id');
  const backupId = backupIdFlagIdx !== -1 ? args[backupIdFlagIdx + 1] : undefined;

  const db = createPgDatabase(env.DATABASE_URL);
  try {
    if (backupId) {
      const run = await db.basePrisma.backupRun.findUnique({ where: { id: backupId } });
      if (!run || !run.r2_key) {
        throw new Error(`BackupRun ${backupId} not found or missing r2_key`);
      }
      const encrypted = await getObjectBuffer(run.r2_key);
      if (!encrypted) {
        throw new Error(`Encrypted artifact ${run.r2_key} could not be fetched`);
      }
      const decrypted = decryptBackupPayload(encrypted, run.sha256_checksum);
      const result = await restoreSqlIntoFreshSchema(db.basePrisma, decrypted.toString('utf8'));
      console.log(
        JSON.stringify({
          mode: 'verify_existing_backup',
          backup_run_id: run.id,
          r2_key: run.r2_key,
          sha256_checksum: run.sha256_checksum,
          ...result,
        }),
      );
      return;
    }

    const dump = await createDatabaseBackupDump(db.basePrisma, { preferPgDump: true });
    const encrypted = encryptBackupPayload(dump.sql);
    const decrypted = decryptBackupPayload(encrypted.encryptedBuffer, encrypted.sha256Checksum);
    const result = await restoreSqlIntoFreshSchema(
      db.basePrisma,
      decrypted.toString('utf8'),
      dump.tableCounts,
    );

    console.log(
      JSON.stringify({
        mode: 'ephemeral_roundtrip_drill',
        dump_method: dump.dumpMethod,
        sha256_checksum: encrypted.sha256Checksum,
        encrypted_bytes: encrypted.encryptedBytes,
        ...result,
      }),
    );
  } finally {
    await db.close();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  executeCliRestoreDrill().catch((err: unknown) => {
    console.error('[restore-drill] Failed:', err);
    process.exit(1);
  });
}
