import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PlansService } from '../billing/plans.service';
import { pgCode, UNIQUE_VIOLATION } from '../common/pg-errors';
import { APP_CONFIG, AppConfig } from '../config/config';
import { Db } from '../database/db';
import { canAssignRole, Role } from '../tenancy/permissions';
import { hashInvitationToken, newInvitationToken } from './invitation-token';

const SEATS_SQL = `SELECT ((SELECT count(*) FROM memberships WHERE tenant_id = app_current_tenant())
                        + (SELECT count(*) FROM invitations WHERE accepted_at IS NULL AND expires_at > now()))::int AS n`;

@Injectable()
export class InvitationsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly plans: PlansService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Runs inside the tenant transaction. Returns the token once; it is never stored or shown again. */
  async create(actorRole: Role, email: string, role: Role) {
    if (!canAssignRole(actorRole, role)) throw new ForbiddenException('only an owner can invite an owner');

    const member = await this.db.query(
      'SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = app_current_tenant() AND u.email = $1',
      [email],
    );
    if (member.rowCount) throw new ConflictException('this person is already a member');

    await this.db.query('DELETE FROM invitations WHERE email = $1 AND accepted_at IS NULL AND expires_at <= now()', [email]);
    await this.plans.assertWithinLimit('seats', SEATS_SQL);

    const { token, hash } = newInvitationToken();
    try {
      const { rows } = await this.db.query<{ id: string; expires_at: Date }>(
        `INSERT INTO invitations (email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, app_current_user(), now() + make_interval(hours => $4))
         RETURNING id, expires_at`,
        [email, role, hash, this.config.invitationTtlHours],
      );
      await this.audit.record({ action: 'invitation.created', targetType: 'invitation', targetId: rows[0].id, metadata: { email, role } });
      // A real deployment emails this link; the starter returns it so you can try the flow.
      return {
        id: rows[0].id,
        email,
        role,
        expiresAt: rows[0].expires_at,
        token,
        acceptUrl: `${this.config.appUrl}/invitations/accept?token=${token}`,
      };
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw new ConflictException('a pending invitation for this email already exists');
      throw err;
    }
  }

  async listPending() {
    const { rows } = await this.db.query(
      `SELECT id, email, role, invited_by AS "invitedBy", expires_at AS "expiresAt", created_at AS "createdAt"
         FROM invitations WHERE accepted_at IS NULL AND expires_at > now() ORDER BY created_at DESC`,
    );
    return { items: rows };
  }

  async revoke(id: string): Promise<void> {
    const { rows } = await this.db.query<{ email: string }>(
      'DELETE FROM invitations WHERE id = $1 AND accepted_at IS NULL RETURNING email',
      [id],
    );
    if (!rows[0]) throw new NotFoundException('invitation not found');
    await this.audit.record({ action: 'invitation.revoked', targetType: 'invitation', targetId: id, metadata: { email: rows[0].email } });
  }

  /**
   * The invitee has no access to the tenant yet, so the token is resolved through
   * the invitation_lookup SECURITY DEFINER function. Only after the token, expiry
   * and email all check out does the transaction switch to that tenant.
   */
  async accept(userId: string, token: string, ip?: string) {
    const hash = hashInvitationToken(token);
    const found = await this.db.transaction({ userId }, async (c) => {
      const inv = (
        await c.query<{ id: string; tenant_id: string; email: string; role: Role; expires_at: Date; accepted_at: Date | null }>(
          'SELECT * FROM invitation_lookup($1)',
          [hash],
        )
      ).rows[0];
      const me = (await c.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId])).rows[0];
      return { inv, me };
    });
    const { inv, me } = found;
    if (!inv) throw new NotFoundException('invitation not found');
    if (inv.accepted_at) throw new GoneException('invitation already used');
    if (inv.expires_at.getTime() <= Date.now()) throw new GoneException('invitation expired');
    if (!me || me.email.toLowerCase() !== inv.email.toLowerCase()) {
      throw new ForbiddenException('this invitation was sent to a different email address');
    }

    return this.db.transaction({ userId, tenantId: inv.tenant_id, ip }, async () => {
      const claimed = await this.db.query(
        'UPDATE invitations SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL RETURNING id',
        [inv.id],
      );
      if (!claimed.rowCount) throw new GoneException('invitation already used');
      const joined = await this.db.query(
        'INSERT INTO memberships (tenant_id, user_id, role) VALUES (app_current_tenant(), $1, $2) ON CONFLICT DO NOTHING',
        [userId, inv.role],
      );
      if (!joined.rowCount) throw new ConflictException('you are already a member of this tenant');
      await this.audit.record({ action: 'member.joined', targetType: 'user', targetId: userId, metadata: { role: inv.role, invitationId: inv.id } });
      return { tenantId: inv.tenant_id, role: inv.role };
    });
  }
}
