import { Injectable } from '@nestjs/common';
import { Db } from '../database/db';

export interface AuditEntry {
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  /** Defaults to the user of the current transaction; pass null for system actors. */
  actorUserId?: string | null;
}

export interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  created_at: Date;
}

/** Writes to the append-only audit log inside the current transaction. */
@Injectable()
export class AuditService {
  constructor(private readonly db: Db) {}

  async record(entry: AuditEntry): Promise<void> {
    const store = this.db.store();
    const actor = entry.actorUserId === undefined ? (store.userId ?? null) : entry.actorUserId;
    await this.db.query(
      `INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, metadata, ip)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor, entry.action, entry.targetType ?? null, entry.targetId ?? null, entry.metadata ?? {}, store.ip ?? null],
    );
  }

  async list(limit: number, before?: string): Promise<AuditLogRow[]> {
    const { rows } = await this.db.query<AuditLogRow>(
      `SELECT id::text, actor_user_id, action, target_type, target_id, metadata, host(ip) AS ip, created_at
         FROM audit_logs
        WHERE ($2::bigint IS NULL OR id < $2::bigint)
        ORDER BY id DESC
        LIMIT $1`,
      [limit, before ?? null],
    );
    return rows;
  }
}
