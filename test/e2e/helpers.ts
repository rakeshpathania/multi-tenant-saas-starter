import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client, Pool } from 'pg';
import Stripe from 'stripe';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { STRIPE, StripeClient } from '../../src/billing/stripe.provider';
import { migrate } from '../../src/database/migrate';

/** A superuser connection to the server, used only to create the test database. */
const ADMIN_URL = process.env.E2E_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const DB_NAME = process.env.E2E_DB_NAME ?? 'saas_e2e';
/** Test-only credentials, generated fresh on every run so nothing secret-looking is committed. */
const testValue = (prefix: string) => `${prefix}-${randomBytes(18).toString('hex')}`;
const APP_PASSWORD = testValue('app');
export const USER_PASSWORD = testValue('user');

function withDb(url: string, db: string, user?: string, password?: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
}

export const OWNER_URL = withDb(ADMIN_URL, DB_NAME);
export const APP_URL = withDb(ADMIN_URL, DB_NAME, 'app_user', APP_PASSWORD);
export const WEBHOOK_SECRET = testValue('whsec');
export const PRICES = { pro: 'price_test_pro', business: 'price_test_business' };

export async function resetDatabase(): Promise<void> {
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
  } finally {
    await admin.end();
  }
  await migrate(OWNER_URL, { appUserPassword: APP_PASSWORD, log: () => undefined });
}

/** Records calls and returns canned objects, so tests never reach Stripe. */
export function fakeStripe() {
  const calls = { customers: 0, checkout: [] as unknown[], portal: 0 };
  const client: StripeClient = {
    customers: {
      create: (async () => {
        calls.customers++;
        return { id: `cus_test_${calls.customers}` };
      }) as never,
    },
    checkout: {
      sessions: {
        create: (async (params: unknown) => {
          calls.checkout.push(params);
          return { id: 'cs_test_1', url: 'https://checkout.stripe.test/session/cs_test_1' };
        }) as never,
      },
    },
    billingPortal: {
      sessions: {
        create: (async () => {
          calls.portal++;
          return { id: 'bps_test_1', url: 'https://billing.stripe.test/session/bps_test_1' };
        }) as never,
      },
    },
  };
  return { client, calls };
}

export async function createApp(stripe: StripeClient): Promise<INestApplication> {
  Object.assign(process.env, {
    DATABASE_URL: APP_URL,
    JWT_SECRET: testValue('jwt'),
    STRIPE_SECRET_KEY: 'sk_test_placeholder',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_PRO: PRICES.pro,
    STRIPE_PRICE_BUSINESS: PRICES.business,
    PLAN_FREE_PROJECTS: '3',
    PLAN_FREE_SEATS: '3',
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(STRIPE)
    .useValue(stripe)
    .compile();
  const app = configureApp(moduleRef.createNestApplication({ rawBody: true }));
  await app.init();
  return app;
}

export interface Session {
  userId: string;
  tenantId: string;
  token: string;
  email: string;
}

let counter = 0;
export async function signup(app: INestApplication, name = 'User'): Promise<Session> {
  counter++;
  const email = `${name.toLowerCase()}${counter}@example.com`;
  const res = await request(app.getHttpServer())
    .post('/auth/signup')
    .send({ email, name, password: USER_PASSWORD, tenantName: `${name}'s workspace` })
    .expect(201);
  return { userId: res.body.userId, tenantId: res.body.tenantId, token: res.body.accessToken, email };
}

/** Invites `user` into `owner`'s tenant with `role` and accepts the invitation. */
export async function addMember(app: INestApplication, owner: Session, user: Session, role: string): Promise<void> {
  const inv = await request(app.getHttpServer())
    .post('/invitations')
    .set(auth(owner))
    .send({ email: user.email, role })
    .expect(201);
  await request(app.getHttpServer())
    .post('/invitations/accept')
    .set('authorization', `Bearer ${user.token}`)
    .send({ token: inv.body.token })
    .expect(200);
}

export function auth(s: Session, tenantId = s.tenantId): Record<string, string> {
  return { authorization: `Bearer ${s.token}`, 'x-tenant-id': tenantId };
}

export function signedWebhook(event: object): { body: string; signature: string } {
  const body = JSON.stringify(event);
  return { body, signature: Stripe.webhooks.generateTestHeaderString({ payload: body, secret: WEBHOOK_SECRET }) };
}

let eventSeq = 0;
export function subscriptionEvent(opts: {
  customer: string;
  type?: string;
  status?: string;
  price?: string;
  created?: number;
  id?: string;
}) {
  eventSeq++;
  const now = Math.floor(Date.now() / 1000);
  return {
    id: opts.id ?? `evt_test_${eventSeq}`,
    object: 'event',
    type: opts.type ?? 'customer.subscription.updated',
    created: opts.created ?? now,
    data: {
      object: {
        id: 'sub_test_1',
        object: 'subscription',
        customer: opts.customer,
        status: opts.status ?? 'active',
        cancel_at_period_end: false,
        items: {
          object: 'list',
          data: [{ id: 'si_test_1', price: { id: opts.price ?? PRICES.pro }, current_period_end: now + 30 * 86400 }],
        },
      },
    },
  };
}

export function ownerPool(): Pool {
  return new Pool({ connectionString: OWNER_URL, max: 2 });
}

export function appUserPool(): Pool {
  return new Pool({ connectionString: APP_URL, max: 2 });
}
