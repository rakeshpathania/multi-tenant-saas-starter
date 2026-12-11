import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, AppConfig, Plan } from '../config/config';
import { Db } from '../database/db';
import { effectivePlan, PlansService } from './plans.service';
import { STRIPE, StripeClient } from './stripe.provider';

export type PaidPlan = Exclude<Plan, 'free'>;

@Injectable()
export class BillingService {
  constructor(
    private readonly db: Db,
    private readonly plans: PlansService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(STRIPE) private readonly stripe: StripeClient | null,
  ) {}

  async overview() {
    const sub = await this.plans.subscription();
    const plan = effectivePlan(sub);
    const usage = (
      await this.db.query<{ projects: number; seats: number }>(
        `SELECT (SELECT count(*) FROM projects)::int AS projects,
                (SELECT count(*) FROM memberships WHERE tenant_id = app_current_tenant())::int AS seats`,
      )
    ).rows[0];
    return {
      plan,
      subscribedPlan: sub?.plan ?? 'free',
      status: sub?.status ?? 'none',
      currentPeriodEnd: sub?.current_period_end ?? null,
      cancelAtPeriodEnd: sub?.cancel_at_period_end ?? false,
      limits: this.config.plans[plan],
      usage,
    };
  }

  /** Starts a Stripe Checkout session for a paid plan and returns its URL. */
  async checkout(plan: PaidPlan): Promise<{ url: string }> {
    const stripe = this.requireStripe();
    const price = this.config.stripe.prices[plan];
    if (!price) throw new ServiceUnavailableException(`no Stripe price is configured for the ${plan} plan`);

    const sub = await this.plans.subscription();
    if (sub?.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(sub.status)) {
      throw new BadRequestException('this tenant already has a subscription; change plans in the billing portal');
    }
    const customer = await this.ensureCustomer();
    const tenantId = this.db.store().tenantId!;
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer,
      client_reference_id: tenantId,
      line_items: [{ price, quantity: 1 }],
      subscription_data: { metadata: { tenant_id: tenantId } },
      metadata: { tenant_id: tenantId },
      success_url: `${this.config.appUrl}/billing?checkout=success`,
      cancel_url: `${this.config.appUrl}/billing?checkout=cancelled`,
    });
    await this.audit.record({ action: 'billing.checkout_started', targetType: 'tenant', targetId: tenantId, metadata: { plan } });
    if (!session.url) throw new ServiceUnavailableException('Stripe did not return a checkout URL');
    return { url: session.url };
  }

  /** Opens the Stripe customer portal, where owners change plan, card or cancel. */
  async portal(): Promise<{ url: string }> {
    const stripe = this.requireStripe();
    const sub = await this.plans.subscription();
    if (!sub?.stripe_customer_id) throw new BadRequestException('no billing account yet; start a checkout first');
    const session = await stripe.billingPortal.sessions.create({
      customer: sub.stripe_customer_id,
      return_url: `${this.config.appUrl}/billing`,
    });
    return { url: session.url };
  }

  /**
   * One Stripe customer per tenant. The tenant row lock stops two concurrent
   * checkouts creating two customers; the idempotency key covers a retry after a
   * crash between Stripe's reply and our commit.
   */
  private async ensureCustomer(): Promise<string> {
    const stripe = this.requireStripe();
    const { rows } = await this.db.query<{ name: string; stripe_customer_id: string | null }>(
      `SELECT t.name, s.stripe_customer_id
         FROM tenants t JOIN subscriptions s ON s.tenant_id = t.id
        WHERE t.id = app_current_tenant()
          FOR UPDATE OF t`,
    );
    if (rows[0]?.stripe_customer_id) return rows[0].stripe_customer_id;
    const tenantId = this.db.store().tenantId!;
    const customer = await stripe.customers.create(
      { name: rows[0]?.name, metadata: { tenant_id: tenantId } },
      { idempotencyKey: `tenant-customer-${tenantId}` },
    );
    await this.db.query('UPDATE subscriptions SET stripe_customer_id = $1, updated_at = now()', [customer.id]);
    return customer.id;
  }

  private requireStripe(): StripeClient {
    if (!this.stripe) throw new ServiceUnavailableException('billing is not configured (set STRIPE_SECRET_KEY)');
    return this.stripe;
  }
}
