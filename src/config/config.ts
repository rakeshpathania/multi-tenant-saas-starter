export const APP_CONFIG = Symbol('APP_CONFIG');

export type Plan = 'free' | 'pro' | 'business';

export interface PlanLimits {
  /** Maximum projects; null means unlimited. */
  projects: number | null;
  /** Maximum members plus pending invitations; null means unlimited. */
  seats: number | null;
}

export interface AppConfig {
  port: number;
  /** Runtime connection. Must be the restricted app_user role, never the owner. */
  databaseUrl: string;
  jwt: { secret: string; ttlSeconds: number };
  appUrl: string;
  invitationTtlHours: number;
  stripe: {
    /** Empty when billing is not configured; billing routes then return 503. */
    secretKey: string;
    webhookSecret: string;
    prices: Record<Exclude<Plan, 'free'>, string>;
  };
  plans: Record<Plan, PlanLimits>;
}

/** The value docker-compose uses for local development. Refused in production. */
export const DEV_JWT_SECRET = 'dev-only-insecure-jwt-secret-change-me-000000';

function int(name: string, fallback: number, env: NodeJS.ProcessEnv): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

/**
 * When DATABASE_URL isn't set but the migration URL and APP_DB_PASSWORD are, connect as
 * app_user on the same server and database. Lets a host generate the app_user password
 * (as the Render Blueprint does) without anyone assembling a second connection string.
 */
export function runtimeDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (!env.MIGRATION_DATABASE_URL || !env.APP_DB_PASSWORD) return undefined;
  const url = new URL(env.MIGRATION_DATABASE_URL);
  url.username = 'app_user';
  url.password = env.APP_DB_PASSWORD; // the URL setter percent-encodes it
  return url.toString();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const secret = env.JWT_SECRET ?? '';
  if (secret.length < 32) throw new Error('JWT_SECRET must be set and at least 32 characters long');
  if (env.NODE_ENV === 'production' && secret === DEV_JWT_SECRET) {
    throw new Error('JWT_SECRET is the development placeholder; set a real secret in production');
  }

  return {
    port: int('PORT', 3000, env),
    databaseUrl: runtimeDatabaseUrl(env) ?? 'postgres://app_user:app_user@localhost:5432/saas',
    jwt: { secret, ttlSeconds: int('JWT_TTL_SECONDS', 3600, env) },
    // Render sets RENDER_EXTERNAL_URL to the service's public URL.
    appUrl: (env.APP_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, ''),
    invitationTtlHours: int('INVITATION_TTL_HOURS', 168, env),
    stripe: {
      secretKey: env.STRIPE_SECRET_KEY ?? '',
      webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
      prices: { pro: env.STRIPE_PRICE_PRO ?? '', business: env.STRIPE_PRICE_BUSINESS ?? '' },
    },
    plans: {
      free: { projects: int('PLAN_FREE_PROJECTS', 3, env), seats: int('PLAN_FREE_SEATS', 3, env) },
      pro: { projects: int('PLAN_PRO_PROJECTS', 50, env), seats: int('PLAN_PRO_SEATS', 20, env) },
      business: { projects: null, seats: null },
    },
  };
}
