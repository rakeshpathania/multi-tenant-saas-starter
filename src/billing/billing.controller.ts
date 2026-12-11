import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { IsIn } from 'class-validator';
import Stripe from 'stripe';
import { Public } from '../auth/public.decorator';
import type { AppRequest } from '../common/request-context';
import { APP_CONFIG, AppConfig } from '../config/config';
import { RequirePermissions } from '../tenancy/require-permissions.decorator';
import { TenantScoped } from '../tenancy/tenant-scoped.decorator';
import { BillingService, PaidPlan } from './billing.service';
import { StripeWebhookService } from './stripe-webhook.service';

class CheckoutDto {
  @IsIn(['pro', 'business'])
  plan: PaidPlan;
}

@Controller('billing')
@TenantScoped()
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('subscription')
  @RequirePermissions('billing:read')
  overview() {
    return this.billing.overview();
  }

  @Post('checkout')
  @RequirePermissions('billing:manage')
  checkout(@Body() dto: CheckoutDto) {
    return this.billing.checkout(dto.plan);
  }

  @Post('portal')
  @RequirePermissions('billing:manage')
  portal() {
    return this.billing.portal();
  }
}

@Controller('webhooks/stripe')
export class StripeWebhookController {
  constructor(
    private readonly webhooks: StripeWebhookService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Verifies the Stripe-Signature header against the raw request body, then applies the event. */
  @Public()
  @Post()
  @HttpCode(200)
  async receive(@Req() req: AppRequest, @Headers('stripe-signature') signature?: string) {
    const secret = this.config.stripe.webhookSecret;
    if (!secret) throw new ServiceUnavailableException('webhooks are not configured (set STRIPE_WEBHOOK_SECRET)');
    if (!signature || !req.rawBody) throw new BadRequestException('missing Stripe signature');

    let event: Stripe.Event;
    try {
      event = Stripe.webhooks.constructEvent(req.rawBody, signature, secret);
    } catch {
      throw new BadRequestException('invalid Stripe signature');
    }
    const outcome = await this.webhooks.handle(event);
    return { received: true, outcome };
  }
}
