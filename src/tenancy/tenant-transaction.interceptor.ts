import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, lastValueFrom } from 'rxjs';
import { AppRequest, clientIp } from '../common/request-context';
import { Db } from '../database/db';

/**
 * Wraps the whole handler in one transaction scoped to the caller and tenant.
 * Repositories call db.query(), which uses this transaction, so every query in
 * the request sees only this tenant's rows and the audit entry commits (or rolls
 * back) together with the change it records.
 */
@Injectable()
export class TenantTransactionInterceptor implements NestInterceptor {
  constructor(private readonly db: Db) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    return new Observable((subscriber) => {
      this.db
        .transaction(
          { userId: req.auth?.userId, tenantId: req.tenant?.tenantId, ip: clientIp(req) },
          () => lastValueFrom(next.handle(), { defaultValue: undefined }),
        )
        .then((value) => {
          subscriber.next(value);
          subscriber.complete();
        })
        .catch((err) => subscriber.error(err));
    });
  }
}
