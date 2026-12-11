import { Global, Inject, Logger, Module, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/config';
import { Db, PG_POOL } from './db';

export async function assertRestrictedRole(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ role: string; rolsuper: boolean; rolbypassrls: boolean; owns: boolean }>(
    `SELECT r.rolname AS role, r.rolsuper, r.rolbypassrls,
            EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname = 'public' AND t.tableowner = r.rolname) AS owns
       FROM pg_roles r WHERE r.rolname = current_user`,
  );
  const r = rows[0];
  if (!r || r.rolsuper || r.rolbypassrls || r.owns) {
    throw new Error(
      `DATABASE_URL connects as "${r?.role}", which bypasses row-level security or owns tables. ` +
        'Connect the API as app_user and keep the owner role for migrations only.',
    );
  }
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new Pool({ connectionString: config.databaseUrl, max: 10 }),
    },
    Db,
  ],
  exports: [PG_POOL, Db],
})
export class DatabaseModule implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onApplicationBootstrap(): Promise<void> {
    await assertRestrictedRole(this.pool);
    Logger.log('database role is restricted (row-level security enforced)', 'Database');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
