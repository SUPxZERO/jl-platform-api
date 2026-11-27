import { executeCliRestoreDrill } from '../src/scripts/restore-drill.js';

executeCliRestoreDrill().catch((err: unknown) => {
  console.error('[restore-drill] Failed:', err);
  process.exit(1);
});
