import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsNumberString, IsOptional, Max, Min } from 'class-validator';
import { RequirePermissions } from '../tenancy/require-permissions.decorator';
import { TenantScoped } from '../tenancy/tenant-scoped.decorator';
import { AuditService } from './audit.service';

class AuditQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 50;

  /** Cursor: return entries older than this id (use nextCursor from the previous page). */
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  before?: string;
}

@Controller('audit-logs')
@TenantScoped()
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit:read')
  async list(@Query() q: AuditQuery) {
    const items = await this.audit.list(q.limit, q.before);
    return { items, nextCursor: items.length === q.limit ? items[items.length - 1].id : null };
  }
}
