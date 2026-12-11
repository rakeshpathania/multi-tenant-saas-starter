import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig, Plan, PlanLimits } from '../config/config';
import { Db } from '../database/db';

/** Subscription states that keep the paid plan. past_due is a grace period while Stripe retries the card. */
const ENTITLED_STATUSES = new Set(['active', 'trialing', 'past_due']);

export interface SubscriptionRow {
  status: string;
  plan: Plan;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  current_period_end: Date | null;
  cancel_at_period_end: boolean;
}

export function effectivePlan(sub: Pick<SubscriptionRow, 'status' | 'plan'> | undefined): Plan {
  if (!sub || sub.plan === 'free') return 'free';
  return ENTITLED_STATUSES.has(sub.status) ? sub.plan : 'free';
}

@Injectable()
export class PlansService {
  constructor(
    private readonly db: Db,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async subscription(): Promise<SubscriptionRow | undefined> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `SELECT status, plan, stripe_customer_id, stripe_subscription_id, current_period_end, cancel_at_period_end
         FROM subscriptions`,
    );
    return rows[0];
  }

  async current(): Promise<{ plan: Plan; limits: PlanLimits }> {
    const plan = effectivePlan(await this.subscription());
    return { plan, limits: this.config.plans[plan] };
  }

  /**
   * Locks the tenant row so concurrent creates are counted one at a time, then
   * checks the count against the plan. Call inside the tenant transaction.
   */
  async assertWithinLimit(kind: keyof PlanLimits, countSql: string): Promise<void> {
    await this.db.query('SELECT 1 FROM tenants WHERE id = app_current_tenant() FOR UPDATE');
    const { plan, limits } = await this.current();
    const limit = limits[kind];
    if (limit === null) return;
    const { rows } = await this.db.query<{ n: number }>(countSql);
    if (rows[0].n >= limit) {
      throw new ForbiddenException(`The ${plan} plan allows ${limit} ${kind}. Upgrade to add more.`);
    }
  }
}
