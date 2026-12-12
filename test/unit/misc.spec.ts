import { slugify } from '../../src/common/slug';
import { DEV_JWT_SECRET, loadConfig } from '../../src/config/config';
import { effectivePlan } from '../../src/billing/plans.service';
import { hashInvitationToken, newInvitationToken } from '../../src/invitations/invitation-token';

describe('slugify', () => {
  it('builds a readable, unique slug', () => {
    const a = slugify('Acme Inc.');
    expect(a).toMatch(/^acme-inc-[0-9a-f]{6}$/);
    expect(slugify('Acme Inc.')).not.toBe(a);
  });

  it('strips accents and falls back for names with no letters', () => {
    expect(slugify('Café Été')).toMatch(/^cafe-ete-/);
    expect(slugify('!!!')).toMatch(/^workspace-/);
  });
});

describe('loadConfig', () => {
  const base = { JWT_SECRET: 'x'.repeat(32) };

  it('requires a JWT secret of at least 32 characters', () => {
    expect(() => loadConfig({})).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(loadConfig(base).jwt.secret).toHaveLength(32);
  });

  it('refuses the development secret in production', () => {
    expect(() => loadConfig({ JWT_SECRET: DEV_JWT_SECRET, NODE_ENV: 'production' })).toThrow(/placeholder/);
    expect(() => loadConfig({ JWT_SECRET: DEV_JWT_SECRET })).not.toThrow();
  });

  it('leaves billing off without a Stripe key and reads plan limits', () => {
    const c = loadConfig({ ...base, PLAN_FREE_PROJECTS: '5' });
    expect(c.stripe.secretKey).toBe('');
    expect(c.plans.free.projects).toBe(5);
    expect(c.plans.business.projects).toBeNull();
    expect(() => loadConfig({ ...base, PLAN_FREE_SEATS: '-1' })).toThrow(/PLAN_FREE_SEATS/);
  });

  it('derives the app_user connection from the migration URL when DATABASE_URL is unset', () => {
    const c = loadConfig({
      ...base,
      MIGRATION_DATABASE_URL: 'postgres://owner:secret@db.example.com:5432/saas?sslmode=require',
      APP_DB_PASSWORD: 'a+b/c=d',
    });
    const url = new URL(c.databaseUrl);
    expect(url.username).toBe('app_user');
    expect(decodeURIComponent(url.password)).toBe('a+b/c=d');
    expect(url.host).toBe('db.example.com:5432');
    expect(url.pathname).toBe('/saas');
    expect(url.searchParams.get('sslmode')).toBe('require');
    expect(loadConfig({ ...base, DATABASE_URL: 'postgres://x@y/z', MIGRATION_DATABASE_URL: 'postgres://o@h/d', APP_DB_PASSWORD: 'p' }).databaseUrl).toBe(
      'postgres://x@y/z',
    );
  });

  it('falls back to the host-provided public URL for APP_URL', () => {
    expect(loadConfig({ ...base, RENDER_EXTERNAL_URL: 'https://demo.onrender.com/' }).appUrl).toBe('https://demo.onrender.com');
    expect(loadConfig({ ...base, APP_URL: 'https://app.example.com', RENDER_EXTERNAL_URL: 'https://x' }).appUrl).toBe('https://app.example.com');
  });
});

describe('effectivePlan', () => {
  it('keeps the paid plan while active, trialing or past due', () => {
    for (const status of ['active', 'trialing', 'past_due']) expect(effectivePlan({ status, plan: 'pro' })).toBe('pro');
  });

  it('falls back to free when the subscription ends or never started', () => {
    for (const status of ['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused']) {
      expect(effectivePlan({ status, plan: 'business' })).toBe('free');
    }
    expect(effectivePlan(undefined)).toBe('free');
  });
});

describe('invitation tokens', () => {
  it('stores only a hash of a long random token', () => {
    const { token, hash } = newInvitationToken();
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashInvitationToken(token)).toBe(hash);
    expect(newInvitationToken().token).not.toBe(token);
  });
});
