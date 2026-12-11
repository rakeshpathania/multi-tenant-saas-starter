import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable, InternalServerErrorException } from '@nestjs/common';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

export const PG_POOL = Symbol('PG_POOL');

/** Who a transaction runs as. These become app.user_id and app.tenant_id for RLS. */
export interface DbContext {
  userId?: string;
  tenantId?: string;
}

export interface TxStore extends DbContext {
  client: PoolClient;
  ip?: string;
}

/**
 * Every query from the API runs inside a transaction that first sets
 * app.user_id and app.tenant_id with set_config(..., true). "true" makes the
 * settings local to the transaction, so a pooled connection never carries one
 * request's tenant into the next request.
 */
@Injectable()
export class Db {
  private readonly als = new AsyncLocalStorage<TxStore>();

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Runs fn in a new transaction scoped to ctx, and makes it the current one for fn. */
  async transaction<T>(ctx: DbContext & { ip?: string }, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.user_id', $1, true), set_config('app.tenant_id', $2, true)",
        [ctx.userId ?? '', ctx.tenantId ?? ''],
      );
      const store: TxStore = { client, userId: ctx.userId, tenantId: ctx.tenantId, ip: ctx.ip };
      const result = await this.als.run(store, () => fn(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** The transaction of the current request. Fails closed if there is none. */
  store(): TxStore {
    const store = this.als.getStore();
    if (!store) throw new InternalServerErrorException('no database transaction in scope');
    return store;
  }

  query<R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
    return this.store().client.query<R>(sql, params);
  }
}
