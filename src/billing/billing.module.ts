import { Module } from '@nestjs/common';
import { BillingController, StripeWebhookController } from './billing.controller';
import { BillingService } from './billing.service';
import { PlansService } from './plans.service';
import { stripeProvider } from './stripe.provider';
import { StripeWebhookService } from './stripe-webhook.service';

@Module({
  controllers: [BillingController, StripeWebhookController],
  providers: [BillingService, PlansService, StripeWebhookService, stripeProvider],
  exports: [PlansService],
})
export class BillingModule {}
