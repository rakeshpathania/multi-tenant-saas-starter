import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

const MIGRATIONS_DIR = join(__dirname, 'migrations');
const LOCK_ID = 747474;

export interface MigrateOptions {
  /** Sets the login password of the runtime role (app_user) after migrating. */
  appUserPassword?: string;
  log?: (msg: string) => void;
}

/**
 * Forward-only migration runner. It connects as the schema owner (never as
 * app_user). Each .sql file runs once, inside a transaction, and is recorded in
 * schema_migrations. An advisory lock stops two processes migrating at once.
 */
export async function migrate(ownerUrl: string, opts: MigrateOptions = {}): Promise<void> {
  const log = opts.log ?? console.log;
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
    const applied = new Set(
      (await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
    );
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    if (opts.appUserPassword) {
      // format(%L) quotes the value as a literal, so the password is never spliced into SQL text.
      const { rows } = await client.query<{ sql: string }>(
        `SELECT format('ALTER ROLE app_user PASSWORD %L', $1::text) AS sql`,
        [opts.appUserPassword],
      );
      await client.query(rows[0].sql);
      log('app_user password set');
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  const url = process.env.MIGRATION_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/saas';
  migrate(url, { appUserPassword: process.env.APP_DB_PASSWORD || undefined })
    .then(() => console.log('migrations up to date'))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
