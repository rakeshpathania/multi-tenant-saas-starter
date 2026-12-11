import { Inject, Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, AppConfig, Plan } from '../config/config';
import { Db } from '../database/db';

export type WebhookOutcome = 'processed' | 'duplicate' | 'ignored' | 'unknown_customer';

function customerId(obj: { customer?: string | { id: string } | null }): string | undefined {
  if (!obj.customer) return undefined;
  return typeof obj.customer === 'string' ? obj.customer : obj.customer.id;
}

/**
 * Applies verified Stripe events. Each event is handled once (stripe_events has the
 * event id as primary key), inside one transaction with the change and its audit
 * entry, so a failure rolls everything back and Stripe's retry reprocesses it.
 */
@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger(StripeWebhookService.name);

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async handle(event: Stripe.Event): Promise<WebhookOutcome> {
    const object = event.data.object as { customer?: string | { id: string } | null };
    const customer = customerId(object);
    if (!customer) return 'ignored';

    // The customer id is the trusted link back to a tenant: we create every customer ourselves.
    const tenantId = await this.db.transaction({}, async (c) => {
      const { rows } = await c.query<{ t: string | null }>('SELECT billing_tenant_for_customer($1) AS t', [customer]);
      return rows[0]?.t ?? undefined;
    });
    if (!tenantId) {
      this.logger.warn(`event ${event.id} (${event.type}) names an unknown customer; ignoring`);
      return 'unknown_customer';
    }

    return this.db.transaction({ tenantId }, async () => {
      const inserted = await this.db.query('INSERT INTO stripe_events (id, type) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [
        event.id,
        event.type,
      ]);
      if (!inserted.rowCount) return 'duplicate';

      switch (event.type) {
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
        case 'customer.subscription.paused':
        case 'customer.subscription.resumed':
          await this.applySubscription(event.data.object, event.created, event.type);
          return 'processed';
        case 'checkout.session.completed':
          await this.audit.record({
            action: 'billing.checkout_completed',
            actorUserId: null,
            targetType: 'tenant',
            targetId: tenantId,
            metadata: { stripeEventId: event.id },
          });
          return 'processed';
        case 'invoice.payment_failed':
          await this.audit.record({
            action: 'billing.payment_failed',
            actorUserId: null,
            targetType: 'tenant',
            targetId: tenantId,
            metadata: { stripeEventId: event.id, attempt: event.data.object.attempt_count },
          });
          return 'processed';
        default:
          return 'ignored';
      }
    });
  }

  planForPrice(priceId: string | undefined): Plan | undefined {
    if (!priceId) return undefined;
    const match = (Object.entries(this.config.stripe.prices) as [Plan, string][]).find(([, id]) => id && id === priceId);
    return match?.[0];
  }

  private async applySubscription(sub: Stripe.Subscription, eventCreated: number, type: string): Promise<void> {
    const item = sub.items.data[0];
    const plan = this.planForPrice(item?.price.id);
    if (!plan) {
      this.logger.warn(`subscription ${sub.id} uses a price that maps to no plan; recording status only`);
    }
    const status = type === 'customer.subscription.deleted' ? 'canceled' : sub.status;
    const periodEnd = item?.current_period_end ? new Date(item.current_period_end * 1000) : null;

    // Stripe doesn't guarantee delivery order. Apply only events newer than the last one applied.
    const { rows } = await this.db.query<{ previous_plan: string; previous_status: string }>(
      `WITH prev AS (SELECT plan, status FROM subscriptions)
       UPDATE subscriptions s
          SET stripe_subscription_id = $1,
              status = $2,
              plan = COALESCE($3, s.plan),
              price_id = $4,
              current_period_end = $5,
              cancel_at_period_end = $6,
              last_event_at = to_timestamp($7),
              updated_at = now()
         FROM prev
        WHERE s.last_event_at IS NULL OR s.last_event_at <= to_timestamp($7)
        RETURNING prev.plan AS previous_plan, prev.status AS previous_status`,
      [sub.id, status, plan ?? null, item?.price.id ?? null, periodEnd, sub.cancel_at_period_end, eventCreated],
    );
    if (!rows[0]) {
      this.logger.log(`skipped out-of-order ${type} for ${sub.id}`);
      return;
    }
    await this.audit.record({
      action: 'billing.subscription_updated',
      actorUserId: null,
      targetType: 'subscription',
      targetId: sub.id,
      metadata: {
        from: { plan: rows[0].previous_plan, status: rows[0].previous_status },
        to: { plan: plan ?? rows[0].previous_plan, status },
      },
    });
  }
}
