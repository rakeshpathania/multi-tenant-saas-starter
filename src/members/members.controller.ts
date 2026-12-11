import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
} from '@nestjs/common';
import { IsIn } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentTenant, CurrentUser, AuthUser, TenantAccess } from '../common/request-context';
import { Db } from '../database/db';
import { canAssignRole, ROLES, Role } from '../tenancy/permissions';
import { RequirePermissions } from '../tenancy/require-permissions.decorator';
import { TenantScoped } from '../tenancy/tenant-scoped.decorator';

class UpdateRoleDto {
  @IsIn(ROLES)
  role: Role;
}

@Controller('members')
@TenantScoped()
export class MembersController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermissions('members:read')
  async list() {
    const { rows } = await this.db.query(
      `SELECT u.id AS "userId", u.email, u.name, m.role, m.created_at AS "joinedAt"
         FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.tenant_id = app_current_tenant()
        ORDER BY m.created_at`,
    );
    return { items: rows };
  }

  @Patch(':userId')
  @RequirePermissions('members:manage')
  async changeRole(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateRoleDto,
    @CurrentTenant() tenant: TenantAccess,
  ) {
    const current = await this.lockAndGetRole(userId);
    if (!canAssignRole(tenant.role, current) || !canAssignRole(tenant.role, dto.role)) {
      throw new ForbiddenException('only an owner can grant the owner role or change an owner');
    }
    if (current === 'owner' && dto.role !== 'owner') await this.assertNotLastOwner();
    await this.db.query('UPDATE memberships SET role = $2 WHERE tenant_id = app_current_tenant() AND user_id = $1', [
      userId,
      dto.role,
    ]);
    await this.audit.record({
      action: 'member.role_changed',
      targetType: 'user',
      targetId: userId,
      metadata: { from: current, to: dto.role },
    });
    return { userId, role: dto.role };
  }

  /** Removes a member. Anyone may remove themselves (leave); removing others needs members:manage. */
  @Delete(':userId')
  @HttpCode(204)
  @RequirePermissions('members:read')
  async remove(
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentTenant() tenant: TenantAccess,
    @CurrentUser() user: AuthUser,
  ) {
    const leaving = userId === user.userId;
    const current = await this.lockAndGetRole(userId);
    if (!leaving && (!['owner', 'admin'].includes(tenant.role) || !canAssignRole(tenant.role, current))) {
      throw new ForbiddenException('you cannot remove this member');
    }
    if (current === 'owner') await this.assertNotLastOwner();
    await this.db.query('DELETE FROM memberships WHERE tenant_id = app_current_tenant() AND user_id = $1', [userId]);
    await this.audit.record({
      action: leaving ? 'member.left' : 'member.removed',
      targetType: 'user',
      targetId: userId,
      metadata: { role: current },
    });
  }

  /** Locks the tenant row so two concurrent demotions can't both pass the last-owner check. */
  private async lockAndGetRole(userId: string): Promise<Role> {
    await this.db.query('SELECT 1 FROM tenants WHERE id = app_current_tenant() FOR UPDATE');
    const { rows } = await this.db.query<{ role: Role }>(
      'SELECT role FROM memberships WHERE tenant_id = app_current_tenant() AND user_id = $1',
      [userId],
    );
    if (!rows[0]) throw new NotFoundException('member not found');
    return rows[0].role;
  }

  private async assertNotLastOwner(): Promise<void> {
    const { rows } = await this.db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM memberships WHERE tenant_id = app_current_tenant() AND role = 'owner'",
    );
    if (rows[0].n <= 1) throw new BadRequestException('a tenant must keep at least one owner');
  }
}
