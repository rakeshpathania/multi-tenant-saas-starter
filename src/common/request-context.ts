import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { Role } from '../tenancy/permissions';

export interface AuthUser {
  userId: string;
}

export interface TenantAccess {
  tenantId: string;
  role: Role;
}

export interface AppRequest extends Request {
  auth?: AuthUser;
  tenant?: TenantAccess;
  rawBody?: Buffer;
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  if (!req.auth) throw new Error('CurrentUser used on a route without authentication');
  return req.auth;
});

export const CurrentTenant = createParamDecorator((_: unknown, ctx: ExecutionContext): TenantAccess => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  if (!req.tenant) throw new Error('CurrentTenant used on a route without TenantGuard');
  return req.tenant;
});

export function clientIp(req: Request): string | undefined {
  return req.ip?.replace(/^::ffff:/, '') || undefined;
}
