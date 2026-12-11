import { Body, Controller, Get, Patch } from '@nestjs/common';
import { IsString, Length } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { Db } from '../database/db';
import { RequirePermissions } from './require-permissions.decorator';
import { TenantScoped } from './tenant-scoped.decorator';

class UpdateTenantDto {
  @IsString()
  @Length(1, 100)
  name: string;
}

@Controller('tenant')
@TenantScoped()
export class TenantController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermissions('tenant:read')
  async get() {
    const { rows } = await this.db.query(
      'SELECT id, name, slug::text AS slug, created_at FROM tenants WHERE id = app_current_tenant()',
    );
    return rows[0];
  }

  @Patch()
  @RequirePermissions('tenant:update')
  async update(@Body() dto: UpdateTenantDto) {
    const { rows } = await this.db.query(
      'UPDATE tenants SET name = $1 WHERE id = app_current_tenant() RETURNING id, name, slug::text AS slug, created_at',
      [dto.name],
    );
    await this.audit.record({ action: 'tenant.renamed', targetType: 'tenant', targetId: rows[0].id, metadata: { name: dto.name } });
    return rows[0];
  }
}
