import { CanActivate, ExecutionContext, ForbiddenException, Injectable, BadRequestException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AppRequest } from '../common/request-context';
import { Db } from '../database/db';
import { can, Permission, Role } from './permissions';
import { REQUIRED_PERMISSIONS } from './require-permissions.decorator';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the tenant from the x-tenant-id header, checks the caller is a member,
 * and checks the route's permissions against the caller's role.
 * The membership lookup runs with only app.user_id set, so RLS limits it to the
 * caller's own memberships.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly db: Db,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    if (!req.auth) throw new ForbiddenException();
    const tenantId = req.header('x-tenant-id');
    if (!tenantId || !UUID.test(tenantId)) throw new BadRequestException('x-tenant-id header must be a tenant id');

    const role = await this.db.transaction({ userId: req.auth.userId }, async (c) => {
      const { rows } = await c.query<{ role: Role }>(
        'SELECT role FROM memberships WHERE tenant_id = $1 AND user_id = $2',
        [tenantId, req.auth!.userId],
      );
      return rows[0]?.role;
    });
    // Same answer for "no such tenant" and "not a member", so tenant ids can't be probed.
    if (!role) throw new ForbiddenException('not a member of this tenant');

    const required =
      this.reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS, [ctx.getHandler(), ctx.getClass()]) ?? [];
    const missing = required.filter((p) => !can(role, p));
    if (missing.length > 0) throw new ForbiddenException(`role "${role}" lacks ${missing.join(', ')}`);

    req.tenant = { tenantId, role };
    return true;
  }
}
