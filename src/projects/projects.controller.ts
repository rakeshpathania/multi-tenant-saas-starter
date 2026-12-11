import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { PlansService } from '../billing/plans.service';
import { Db } from '../database/db';
import { RequirePermissions } from '../tenancy/require-permissions.decorator';
import { TenantScoped } from '../tenancy/tenant-scoped.decorator';

class CreateProjectDto {
  @IsString()
  @Length(1, 120)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

class UpdateProjectDto {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

interface ProjectRow {
  id: string;
  name: string;
  description: string;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, name, description, created_by, created_at, updated_at';

/**
 * The sample tenant resource. Note what is missing: no query filters on
 * tenant_id. Row-level security adds that filter to every statement, and the
 * tenant_id column defaults to the transaction's tenant on insert.
 */
@Controller('projects')
@TenantScoped()
export class ProjectsController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly plans: PlansService,
  ) {}

  @Get()
  @RequirePermissions('projects:read')
  async list() {
    const { rows } = await this.db.query<ProjectRow>(`SELECT ${COLUMNS} FROM projects ORDER BY created_at DESC`);
    return { items: rows };
  }

  @Post()
  @RequirePermissions('projects:write')
  async create(@Body() dto: CreateProjectDto) {
    await this.plans.assertWithinLimit('projects', 'SELECT count(*)::int AS n FROM projects');
    const { rows } = await this.db.query<ProjectRow>(
      `INSERT INTO projects (name, description, created_by) VALUES ($1, $2, app_current_user()) RETURNING ${COLUMNS}`,
      [dto.name, dto.description ?? ''],
    );
    await this.audit.record({ action: 'project.created', targetType: 'project', targetId: rows[0].id, metadata: { name: dto.name } });
    return rows[0];
  }

  @Get(':id')
  @RequirePermissions('projects:read')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const { rows } = await this.db.query<ProjectRow>(`SELECT ${COLUMNS} FROM projects WHERE id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('project not found');
    return rows[0];
  }

  @Patch(':id')
  @RequirePermissions('projects:write')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProjectDto) {
    const { rows } = await this.db.query<ProjectRow>(
      `UPDATE projects
          SET name = COALESCE($2, name), description = COALESCE($3, description), updated_at = now()
        WHERE id = $1
        RETURNING ${COLUMNS}`,
      [id, dto.name ?? null, dto.description ?? null],
    );
    if (!rows[0]) throw new NotFoundException('project not found');
    await this.audit.record({ action: 'project.updated', targetType: 'project', targetId: id, metadata: { fields: Object.keys(dto) } });
    return rows[0];
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('projects:delete')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const { rows } = await this.db.query<{ name: string }>('DELETE FROM projects WHERE id = $1 RETURNING name', [id]);
    if (!rows[0]) throw new NotFoundException('project not found');
    await this.audit.record({ action: 'project.deleted', targetType: 'project', targetId: id, metadata: { name: rows[0].name } });
  }
}
