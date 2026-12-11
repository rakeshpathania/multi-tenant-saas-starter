import { applyDecorators, UseGuards, UseInterceptors } from '@nestjs/common';
import { TenantGuard } from './tenant.guard';
import { TenantTransactionInterceptor } from './tenant-transaction.interceptor';

/** A controller whose routes act inside one tenant (chosen by the x-tenant-id header). */
export const TenantScoped = () => applyDecorators(UseGuards(TenantGuard), UseInterceptors(TenantTransactionInterceptor));
