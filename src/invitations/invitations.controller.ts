import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { IsEmail, IsIn, IsString, Length, MaxLength } from 'class-validator';
import { AppRequest, AuthUser, clientIp, CurrentTenant, CurrentUser, TenantAccess } from '../common/request-context';
import { ROLES, Role } from '../tenancy/permissions';
import { RequirePermissions } from '../tenancy/require-permissions.decorator';
import { TenantScoped } from '../tenancy/tenant-scoped.decorator';
import { InvitationsService } from './invitations.service';

class CreateInvitationDto {
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsIn(ROLES)
  role: Role;
}

class AcceptInvitationDto {
  @IsString()
  @Length(20, 100)
  token: string;
}

@Controller('invitations')
@TenantScoped()
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post()
  @RequirePermissions('members:manage')
  create(@Body() dto: CreateInvitationDto, @CurrentTenant() tenant: TenantAccess) {
    return this.invitations.create(tenant.role, dto.email, dto.role);
  }

  @Get()
  @RequirePermissions('members:manage')
  list() {
    return this.invitations.listPending();
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('members:manage')
  revoke(@Param('id', ParseUUIDPipe) id: string) {
    return this.invitations.revoke(id);
  }
}

/** Accepting is not tenant-scoped: the invitee isn't a member until it succeeds. */
@Controller('invitations/accept')
export class AcceptInvitationController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post()
  @HttpCode(200)
  accept(@Body() dto: AcceptInvitationDto, @CurrentUser() user: AuthUser, @Req() req: AppRequest) {
    return this.invitations.accept(user.userId, dto.token, clientIp(req));
  }
}
