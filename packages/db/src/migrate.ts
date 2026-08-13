import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb, type DbHandle } from './client.js';

/**
 * Migrations live in the repo and run on API boot, so a fresh `docker compose
 * up` produces a working schema with no manual step. Drizzle's migrator takes
 * an advisory lock, so the api and worker starting together is safe.
 */
export const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');

export async function runMigrations(handle: DbHandle): Promise<void> {
  await migrate(handle.db, { migrationsFolder: MIGRATIONS_FOLDER });
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required to run migrations.');
    process.exit(1);
  }
  const handle = createDb(databaseUrl, { max: 1 });
  try {
    await runMigrations(handle);
    console.log('migrations applied');
  } finally {
    await handle.close();
  }
}

// Run only when invoked directly (`pnpm db:migrate`), not when imported by the
// API's boot sequence.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
