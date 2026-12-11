import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { pgCode, UNIQUE_VIOLATION } from '../common/pg-errors';
import { slugify } from '../common/slug';
import { Db } from '../database/db';
import { dummyPasswordHash, hashPassword, verifyPassword } from './password';

export interface TenantSummary {
  id: string;
  name: string;
  slug: string;
  role: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  issueToken(userId: string): Promise<string> {
    return this.jwt.signAsync({ sub: userId });
  }

  /** Creates the user, their first tenant, the owner membership and a free subscription in one transaction. */
  async signup(input: { email: string; name: string; password: string; tenantName: string }, ip?: string) {
    const userId = randomUUID();
    const tenantId = randomUUID();
    const passwordHash = await hashPassword(input.password);
    try {
      await this.db.transaction({ userId, tenantId, ip }, async () => {
        await this.db.query('INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)', [
          userId,
          input.email,
          input.name,
          passwordHash,
        ]);
        await this.createTenantRows(userId, tenantId, input.tenantName);
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw new ConflictException('an account with this email already exists');
      throw err;
    }
    return { userId, tenantId, accessToken: await this.issueToken(userId) };
  }

  async createTenant(userId: string, name: string, ip?: string): Promise<TenantSummary> {
    const tenantId = randomUUID();
    return this.db.transaction({ userId, tenantId, ip }, () => this.createTenantRows(userId, tenantId, name));
  }

  async login(email: string, password: string): Promise<{ accessToken: string; userId: string }> {
    // auth_find_user is the one SECURITY DEFINER read of users: there is no user context yet.
    const user = await this.db.transaction({}, async (c) => {
      const { rows } = await c.query<{ id: string; password_hash: string }>('SELECT * FROM auth_find_user($1)', [email]);
      return rows[0];
    });
    const ok = await verifyPassword(password, user?.password_hash ?? (await dummyPasswordHash()));
    if (!user || !ok) throw new UnauthorizedException('invalid email or password');
    return { userId: user.id, accessToken: await this.issueToken(user.id) };
  }

  async me(userId: string) {
    return this.db.transaction({ userId }, async (c) => {
      const user = (
        await c.query<{ id: string; email: string; name: string; created_at: Date }>(
          'SELECT id, email, name, created_at FROM users WHERE id = $1',
          [userId],
        )
      ).rows[0];
      if (!user) throw new UnauthorizedException('account no longer exists');
      const tenants = (
        await c.query<TenantSummary>(
          `SELECT t.id, t.name, t.slug::text AS slug, m.role
             FROM memberships m JOIN tenants t ON t.id = m.tenant_id
            WHERE m.user_id = $1
            ORDER BY t.created_at`,
          [userId],
        )
      ).rows;
      return { ...user, tenants };
    });
  }

  private async createTenantRows(userId: string, tenantId: string, name: string): Promise<TenantSummary> {
    const slug = slugify(name);
    await this.db.query('INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3)', [tenantId, name, slug]);
    await this.db.query("INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')", [
      tenantId,
      userId,
    ]);
    await this.db.query('INSERT INTO subscriptions (tenant_id) VALUES ($1)', [tenantId]);
    await this.audit.record({ action: 'tenant.created', targetType: 'tenant', targetId: tenantId, metadata: { name } });
    return { id: tenantId, name, slug, role: 'owner' };
  }
}
