import { Provider } from '@nestjs/common';
import Stripe from 'stripe';
import { APP_CONFIG, AppConfig } from '../config/config';

export const STRIPE = Symbol('STRIPE');

/** The parts of the Stripe client this app calls, so tests can pass a fake. */
export interface StripeClient {
  customers: Pick<Stripe['customers'], 'create'>;
  checkout: { sessions: Pick<Stripe['checkout']['sessions'], 'create'> };
  billingPortal: { sessions: Pick<Stripe['billingPortal']['sessions'], 'create'> };
}

export const stripeProvider: Provider = {
  provide: STRIPE,
  inject: [APP_CONFIG],
  useFactory: (config: AppConfig): StripeClient | null =>
    config.stripe.secretKey ? new Stripe(config.stripe.secretKey, { maxNetworkRetries: 2, timeout: 20_000 }) : null,
};
