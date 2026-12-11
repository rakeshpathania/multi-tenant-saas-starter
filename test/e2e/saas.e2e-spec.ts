import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { assertRestrictedRole } from '../../src/database/database.module';
import {
  USER_PASSWORD,
  addMember,
  appUserPool,
  auth,
  createApp,
  fakeStripe,
  ownerPool,
  PRICES,
  resetDatabase,
  Session,
  signedWebhook,
  signup,
  subscriptionEvent,
} from './helpers';

describe('multi-tenant SaaS starter (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let stripe: ReturnType<typeof fakeStripe>;
  let owner: Pool;
  let appUser: Pool;

  beforeAll(async () => {
    await resetDatabase();
    stripe = fakeStripe();
    app = await createApp(stripe.client);
    http = app.getHttpServer();
    owner = ownerPool();
    appUser = appUserPool();
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
    await appUser?.end();
  });

  describe('accounts', () => {
    it('signs up, logs in and lists the user’s tenants', async () => {
      const alice = await signup(app, 'Alice');
      const login = await request(http)
        .post('/auth/login')
        .send({ email: alice.email, password: USER_PASSWORD })
        .expect(200);
      const me = await request(http).get('/me').set('authorization', `Bearer ${login.body.accessToken}`).expect(200);
      expect(me.body.email).toBe(alice.email);
      expect(me.body.tenants).toEqual([expect.objectContaining({ id: alice.tenantId, role: 'owner' })]);
      expect(me.body).not.toHaveProperty('password_hash');
    });

    it('gives the same answer for a wrong password and an unknown email', async () => {
      const bob = await signup(app, 'Bob');
      const wrong = await request(http).post('/auth/login').send({ email: bob.email, password: 'nope-nope-nope' });
      const unknown = await request(http).post('/auth/login').send({ email: 'nobody@example.com', password: 'nope-nope-nope' });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body.message).toBe(unknown.body.message);
    });

    it('rejects a duplicate email, a missing token and a forged token', async () => {
      const carol = await signup(app, 'Carol');
      await request(http)
        .post('/auth/signup')
        .send({ email: carol.email.toUpperCase(), name: 'C', password: USER_PASSWORD, tenantName: 'X' })
        .expect(409);
      await request(http).get('/me').expect(401);
      await request(http).get('/me').set('authorization', `Bearer ${carol.token.slice(0, -2)}xx`).expect(401);
    });

    it('lets a user create a second tenant and switch between them', async () => {
      const dan = await signup(app, 'Dan');
      const second = await request(http).post('/tenants').set('authorization', `Bearer ${dan.token}`).send({ name: 'Side project' }).expect(201);
      await request(http).post('/projects').set(auth(dan)).send({ name: 'in first' }).expect(201);
      await request(http).post('/projects').set(auth(dan, second.body.id)).send({ name: 'in second' }).expect(201);
      const first = await request(http).get('/projects').set(auth(dan)).expect(200);
      const other = await request(http).get('/projects').set(auth(dan, second.body.id)).expect(200);
      expect(first.body.items.map((p: { name: string }) => p.name)).toEqual(['in first']);
      expect(other.body.items.map((p: { name: string }) => p.name)).toEqual(['in second']);
    });
  });

  describe('tenant isolation', () => {
    let a: Session;
    let b: Session;
    let aProject: string;

    beforeAll(async () => {
      a = await signup(app, 'Erin');
      b = await signup(app, 'Frank');
      aProject = (await request(http).post('/projects').set(auth(a)).send({ name: 'secret plan' }).expect(201)).body.id;
    });

    it('refuses a tenant the caller does not belong to', async () => {
      await request(http).get('/projects').set(auth(b, a.tenantId)).expect(403);
      await request(http).get('/projects').set(auth(b, '00000000-0000-4000-8000-000000000000')).expect(403);
      await request(http).get('/projects').set({ authorization: `Bearer ${b.token}` }).expect(400);
    });

    it('cannot reach another tenant’s row by id, even from a valid tenant', async () => {
      await request(http).get(`/projects/${aProject}`).set(auth(b)).expect(404);
      await request(http).patch(`/projects/${aProject}`).set(auth(b)).send({ name: 'pwned' }).expect(404);
      await request(http).delete(`/projects/${aProject}`).set(auth(b)).expect(404);
      const still = await request(http).get(`/projects/${aProject}`).set(auth(a)).expect(200);
      expect(still.body.name).toBe('secret plan');
    });

    it('enforces isolation in Postgres itself, without any WHERE clause', async () => {
      const c = await appUser.connect();
      try {
        await c.query('BEGIN');
        // No tenant set: every tenant table looks empty.
        expect((await c.query('SELECT * FROM projects')).rowCount).toBe(0);
        expect((await c.query('SELECT * FROM tenants')).rowCount).toBe(0);

        await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [b.tenantId, b.userId]);
        expect((await c.query('SELECT * FROM projects WHERE id = $1', [aProject])).rowCount).toBe(0);
        expect((await c.query('UPDATE projects SET name = $1 WHERE id = $2', ['x', aProject])).rowCount).toBe(0);

        await c.query('SAVEPOINT s');
        await expect(c.query('INSERT INTO projects (tenant_id, name) VALUES ($1, $2)', [a.tenantId, 'smuggled'])).rejects.toThrow(
          /row-level security/,
        );
        await c.query('ROLLBACK TO SAVEPOINT s');
        await expect(c.query('SELECT password_hash FROM users')).rejects.toThrow(/permission denied/);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    });

    it('refuses to start as a role that bypasses row-level security', async () => {
      await expect(assertRestrictedRole(owner)).rejects.toThrow(/bypasses row-level security/);
      await expect(assertRestrictedRole(appUser)).resolves.toBeUndefined();
    });
  });

  describe('roles', () => {
    let ownerS: Session;
    let admin: Session;
    let member: Session;
    let viewer: Session;

    beforeAll(async () => {
      ownerS = await signup(app, 'Grace');
      admin = await signup(app, 'Heidi');
      member = await signup(app, 'Ivan');
      viewer = await signup(app, 'Judy');
      await addMember(app, ownerS, admin, 'admin');
      await addMember(app, ownerS, member, 'member');
      // The free plan has 3 seats; upgrade so a fourth person fits.
      await owner.query("UPDATE subscriptions SET plan = 'pro', status = 'active' WHERE tenant_id = $1", [ownerS.tenantId]);
      await addMember(app, ownerS, viewer, 'viewer');
    });

    it('lets each role do only what it is allowed to', async () => {
      await request(http).post('/projects').set(auth(viewer, ownerS.tenantId)).send({ name: 'v' }).expect(403);
      const p = await request(http).post('/projects').set(auth(member, ownerS.tenantId)).send({ name: 'm' }).expect(201);
      await request(http).get('/projects').set(auth(viewer, ownerS.tenantId)).expect(200);
      await request(http).delete(`/projects/${p.body.id}`).set(auth(member, ownerS.tenantId)).expect(403);
      await request(http).get('/audit-logs').set(auth(member, ownerS.tenantId)).expect(403);
      await request(http).delete(`/projects/${p.body.id}`).set(auth(admin, ownerS.tenantId)).expect(204);
      await request(http).post('/billing/checkout').set(auth(admin, ownerS.tenantId)).send({ plan: 'pro' }).expect(403);
    });

    it('keeps the owner role in the owner’s hands', async () => {
      await request(http).patch(`/members/${member.userId}`).set(auth(admin, ownerS.tenantId)).send({ role: 'owner' }).expect(403);
      await request(http).patch(`/members/${ownerS.userId}`).set(auth(admin, ownerS.tenantId)).send({ role: 'viewer' }).expect(403);
      await request(http).delete(`/members/${ownerS.userId}`).set(auth(admin, ownerS.tenantId)).expect(403);
      await request(http).post('/invitations').set(auth(admin, ownerS.tenantId)).send({ email: 'x@example.com', role: 'owner' }).expect(403);
      await request(http).patch(`/members/${viewer.userId}`).set(auth(admin, ownerS.tenantId)).send({ role: 'member' }).expect(200);
    });

    it('never leaves a tenant without an owner', async () => {
      const res = await request(http).patch(`/members/${ownerS.userId}`).set(auth(ownerS)).send({ role: 'admin' }).expect(400);
      expect(res.body.message).toMatch(/at least one owner/);
      await request(http).delete(`/members/${ownerS.userId}`).set(auth(ownerS)).expect(400);
      // With a second owner, the first can step down.
      await request(http).patch(`/members/${admin.userId}`).set(auth(ownerS)).send({ role: 'owner' }).expect(200);
      await request(http).patch(`/members/${ownerS.userId}`).set(auth(ownerS)).send({ role: 'admin' }).expect(200);
    });

    it('lets any member leave on their own', async () => {
      await request(http).delete(`/members/${viewer.userId}`).set(auth(viewer, ownerS.tenantId)).expect(204);
      await request(http).get('/projects').set(auth(viewer, ownerS.tenantId)).expect(403);
    });
  });

  describe('invitations', () => {
    let host: Session;
    let guest: Session;
    let stranger: Session;

    beforeAll(async () => {
      host = await signup(app, 'Karl');
      guest = await signup(app, 'Liam');
      stranger = await signup(app, 'Mona');
    });

    it('accepts only for the invited email, and only once', async () => {
      const inv = await request(http).post('/invitations').set(auth(host)).send({ email: guest.email, role: 'member' }).expect(201);
      expect(inv.body.token).toBeDefined();
      await request(http).post('/invitations').set(auth(host)).send({ email: guest.email, role: 'member' }).expect(409);

      await request(http)
        .post('/invitations/accept')
        .set('authorization', `Bearer ${stranger.token}`)
        .send({ token: inv.body.token })
        .expect(403);
      const ok = await request(http)
        .post('/invitations/accept')
        .set('authorization', `Bearer ${guest.token}`)
        .send({ token: inv.body.token })
        .expect(200);
      expect(ok.body).toEqual({ tenantId: host.tenantId, role: 'member' });
      await request(http)
        .post('/invitations/accept')
        .set('authorization', `Bearer ${guest.token}`)
        .send({ token: inv.body.token })
        .expect(410);
      await request(http).get('/projects').set(auth(guest, host.tenantId)).expect(200);
    });

    it('stores only a hash of the token', async () => {
      const inv = await request(http).post('/invitations').set(auth(host)).send({ email: 'later@example.com', role: 'viewer' }).expect(201);
      const { rows } = await owner.query('SELECT token_hash FROM invitations WHERE id = $1', [inv.body.id]);
      expect(rows[0].token_hash).not.toContain(inv.body.token);
      const pending = await request(http).get('/invitations').set(auth(host)).expect(200);
      expect(JSON.stringify(pending.body)).not.toContain(inv.body.token);
      await request(http).delete(`/invitations/${inv.body.id}`).set(auth(host)).expect(204);
    });

    it('rejects an unknown or expired token', async () => {
      await request(http)
        .post('/invitations/accept')
        .set('authorization', `Bearer ${guest.token}`)
        .send({ token: 'x'.repeat(43) })
        .expect(404);
      const inv = await request(http).post('/invitations').set(auth(host)).send({ email: stranger.email, role: 'viewer' }).expect(201);
      await owner.query("UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE id = $1", [inv.body.id]);
      await request(http)
        .post('/invitations/accept')
        .set('authorization', `Bearer ${stranger.token}`)
        .send({ token: inv.body.token })
        .expect(410);
    });
  });

  describe('audit log', () => {
    it('records changes with the actor and pages with a cursor', async () => {
      const s = await signup(app, 'Nina');
      for (const name of ['one', 'two']) await request(http).post('/projects').set(auth(s)).send({ name }).expect(201);
      const page1 = await request(http).get('/audit-logs?limit=2').set(auth(s)).expect(200);
      expect(page1.body.items.map((e: { action: string }) => e.action)).toEqual(['project.created', 'project.created']);
      expect(page1.body.items[0].actor_user_id).toBe(s.userId);
      const page2 = await request(http).get(`/audit-logs?limit=2&before=${page1.body.nextCursor}`).set(auth(s)).expect(200);
      expect(page2.body.items.map((e: { action: string }) => e.action)).toEqual(['tenant.created']);
      expect(page2.body.nextCursor).toBeNull();
    });

    it('rolls the audit entry back with a failed change', async () => {
      const s = await signup(app, 'Omar');
      for (const name of ['1', '2', '3']) await request(http).post('/projects').set(auth(s)).send({ name }).expect(201);
      await request(http).post('/projects').set(auth(s)).send({ name: '4' }).expect(403);
      const { rows } = await owner.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'project.created'", [
        s.tenantId,
      ]);
      expect(rows[0].n).toBe(3);
    });

    it('cannot be edited or deleted, even by the table owner', async () => {
      await expect(appUser.query('UPDATE audit_logs SET action = $1', ['x'])).rejects.toThrow(/permission denied/);
      await expect(appUser.query('DELETE FROM audit_logs')).rejects.toThrow(/permission denied/);
      await expect(owner.query("UPDATE audit_logs SET action = 'tampered'")).rejects.toThrow(/append-only/);
      await expect(owner.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
      await expect(owner.query('TRUNCATE audit_logs')).rejects.toThrow(/append-only/);
    });
  });

  describe('billing', () => {
    let s: Session;
    let customer: string;

    beforeAll(async () => {
      s = await signup(app, 'Pat');
    });

    it('starts a checkout with one Stripe customer per tenant', async () => {
      const before = stripe.calls.customers;
      const res = await request(http).post('/billing/checkout').set(auth(s)).send({ plan: 'pro' }).expect(201);
      expect(res.body.url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
      await request(http).post('/billing/checkout').set(auth(s)).send({ plan: 'business' }).expect(201);
      expect(stripe.calls.customers - before).toBe(1);
      const params = stripe.calls.checkout.at(-1) as Record<string, unknown>;
      expect(params).toMatchObject({
        mode: 'subscription',
        client_reference_id: s.tenantId,
        line_items: [{ price: PRICES.business, quantity: 1 }],
        subscription_data: { metadata: { tenant_id: s.tenantId } },
      });
      customer = (await owner.query('SELECT stripe_customer_id FROM subscriptions WHERE tenant_id = $1', [s.tenantId])).rows[0]
        .stripe_customer_id;
      await request(http).post('/billing/checkout').set(auth(s)).send({ plan: 'enterprise' }).expect(400);
      await request(http).post('/billing/portal').set(auth(s)).expect(201);
    });

    it('rejects a webhook with a bad or missing signature', async () => {
      const { body } = signedWebhook(subscriptionEvent({ customer }));
      await request(http).post('/webhooks/stripe').set('content-type', 'application/json').send(body).expect(400);
      await request(http)
        .post('/webhooks/stripe')
        .set('content-type', 'application/json')
        .set('stripe-signature', 't=1,v1=deadbeef')
        .send(body)
        .expect(400);
    });

    it('applies a subscription, ignores duplicates and older events, and lifts the plan limits', async () => {
      const t0 = Math.floor(Date.now() / 1000);
      const activated = subscriptionEvent({ customer, status: 'active', price: PRICES.pro, created: t0 });
      const send = async (event: object) => {
        const { body, signature } = signedWebhook(event);
        return request(http)
          .post('/webhooks/stripe')
          .set('content-type', 'application/json')
          .set('stripe-signature', signature)
          .send(body)
          .expect(200);
      };

      expect((await send(activated)).body.outcome).toBe('processed');
      expect((await send(activated)).body.outcome).toBe('duplicate');
      // An older event delivered late must not undo the newer one.
      const stale = subscriptionEvent({ customer, status: 'incomplete', price: PRICES.pro, created: t0 - 60 });
      expect((await send(stale)).body.outcome).toBe('processed');

      let overview = await request(http).get('/billing/subscription').set(auth(s)).expect(200);
      expect(overview.body).toMatchObject({ plan: 'pro', status: 'active', limits: { projects: 50 } });
      for (const name of ['1', '2', '3', '4']) await request(http).post('/projects').set(auth(s)).send({ name }).expect(201);

      const failed = { id: 'evt_inv_1', object: 'event', type: 'invoice.payment_failed', created: t0 + 5, data: { object: { id: 'in_1', customer, attempt_count: 1 } } };
      expect((await send(failed)).body.outcome).toBe('processed');

      await send(subscriptionEvent({ customer, type: 'customer.subscription.deleted', status: 'canceled', created: t0 + 10 }));
      overview = await request(http).get('/billing/subscription').set(auth(s)).expect(200);
      expect(overview.body).toMatchObject({ plan: 'free', status: 'canceled' });
      // Existing projects stay; new ones are blocked until they upgrade again.
      await request(http).post('/projects').set(auth(s)).send({ name: '5' }).expect(403);

      const actions = (
        await owner.query('SELECT action, actor_user_id FROM audit_logs WHERE tenant_id = $1 AND action LIKE $2 ORDER BY id', [
          s.tenantId,
          'billing.%',
        ])
      ).rows;
      expect(actions.map((r) => r.action)).toEqual([
        'billing.checkout_started',
        'billing.checkout_started',
        'billing.subscription_updated',
        'billing.payment_failed',
        'billing.subscription_updated',
      ]);
      expect(actions.slice(2).every((r) => r.actor_user_id === null)).toBe(true);
    });

    it('ignores events for customers it did not create', async () => {
      const { body, signature } = signedWebhook(subscriptionEvent({ customer: 'cus_someone_else' }));
      const res = await request(http)
        .post('/webhooks/stripe')
        .set('content-type', 'application/json')
        .set('stripe-signature', signature)
        .send(body)
        .expect(200);
      expect(res.body.outcome).toBe('unknown_customer');
    });
  });
});
