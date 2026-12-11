-- Multi-tenant schema protected by Postgres row-level security (RLS).
--
-- Two roles:
--   * the migration role (owner of every table; must be superuser or BYPASSRLS)
--   * app_user, which the API connects as. It is not an owner, has no BYPASSRLS,
--     and can only see rows for the tenant and user set on its transaction:
--       SELECT set_config('app.tenant_id', '<uuid>', true), set_config('app.user_id', '<uuid>', true)
-- A query that forgets a WHERE tenant_id = ... still cannot read another tenant's rows.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS citext;

CREATE FUNCTION app_current_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app_current_user() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- Tables -------------------------------------------------------------------

CREATE TABLE tenants (
  id         UUID PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       CITEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            UUID PRIMARY KEY,
  email         CITEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);

CREATE TABLE projects (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL DEFAULT app_current_tenant() REFERENCES tenants(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX projects_tenant_idx ON projects (tenant_id, created_at DESC);

CREATE TABLE invitations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL DEFAULT app_current_tenant() REFERENCES tenants(id) ON DELETE CASCADE,
  email       CITEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  token_hash  TEXT NOT NULL UNIQUE,          -- sha256 of the token; the token itself is never stored
  invited_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invitations_pending_email ON invitations (tenant_id, email) WHERE accepted_at IS NULL;

CREATE TABLE audit_logs (
  id            BIGSERIAL PRIMARY KEY,
  tenant_id     UUID NOT NULL DEFAULT app_current_tenant() REFERENCES tenants(id),
  actor_user_id UUID,                        -- null for system actors such as Stripe webhooks
  action        TEXT NOT NULL,
  target_type   TEXT,
  target_id     TEXT,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip            INET,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_tenant_idx ON audit_logs (tenant_id, id DESC);

CREATE TABLE subscriptions (
  tenant_id              UUID PRIMARY KEY DEFAULT app_current_tenant() REFERENCES tenants(id) ON DELETE CASCADE,
  stripe_customer_id     TEXT UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  status                 TEXT NOT NULL DEFAULT 'none',
  plan                   TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'business')),
  price_id               TEXT,
  current_period_end     TIMESTAMPTZ,
  cancel_at_period_end   BOOLEAN NOT NULL DEFAULT false,
  last_event_at          TIMESTAMPTZ,      -- Stripe event time of the last applied update (drops out-of-order events)
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Processed Stripe event ids: makes webhook handling idempotent.
CREATE TABLE stripe_events (
  id          TEXT PRIMARY KEY,
  tenant_id   UUID NOT NULL DEFAULT app_current_tenant() REFERENCES tenants(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Audit log is append-only, even for the table owner ---------------------------

CREATE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% blocked)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_logs_no_update_delete BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_immutable();

-- Row-level security -----------------------------------------------------------

ALTER TABLE tenants       ENABLE ROW LEVEL SECURITY;
ALTER TABLE users         ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships   ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects      ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations   ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE tenants       FORCE ROW LEVEL SECURITY;
ALTER TABLE users         FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships   FORCE ROW LEVEL SECURITY;
ALTER TABLE projects      FORCE ROW LEVEL SECURITY;
ALTER TABLE invitations   FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_logs    FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;

-- A user sees the current tenant, plus the tenants they belong to (for the tenant switcher).
CREATE POLICY tenants_select ON tenants FOR SELECT USING (
  id = app_current_tenant()
  OR EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = tenants.id AND m.user_id = app_current_user())
);
CREATE POLICY tenants_insert ON tenants FOR INSERT WITH CHECK (id = app_current_tenant());
CREATE POLICY tenants_update ON tenants FOR UPDATE USING (id = app_current_tenant()) WITH CHECK (id = app_current_tenant());

-- A user sees themselves and the other members of the current tenant.
CREATE POLICY users_select ON users FOR SELECT USING (
  id = app_current_user()
  OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.tenant_id = app_current_tenant())
);
CREATE POLICY users_insert ON users FOR INSERT WITH CHECK (id = app_current_user());
CREATE POLICY users_update ON users FOR UPDATE USING (id = app_current_user()) WITH CHECK (id = app_current_user());

CREATE POLICY memberships_select ON memberships FOR SELECT USING (
  tenant_id = app_current_tenant() OR user_id = app_current_user()
);
CREATE POLICY memberships_write ON memberships FOR ALL
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

CREATE POLICY tenant_isolation ON projects      FOR ALL USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
CREATE POLICY tenant_isolation ON invitations   FOR ALL USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
CREATE POLICY tenant_isolation ON subscriptions FOR ALL USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
CREATE POLICY tenant_isolation ON stripe_events FOR ALL USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

CREATE POLICY audit_select ON audit_logs FOR SELECT USING (tenant_id = app_current_tenant());
CREATE POLICY audit_insert ON audit_logs FOR INSERT WITH CHECK (tenant_id = app_current_tenant());

-- Narrow, audited escape hatches (SECURITY DEFINER) -------------------------------

-- Login has to find a user by email before any user context exists.
CREATE FUNCTION auth_find_user(p_email CITEXT)
RETURNS TABLE (id UUID, password_hash TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT u.id, u.password_hash FROM users u WHERE u.email = p_email $$;

-- Accepting an invitation has to resolve the token before the tenant is known.
CREATE FUNCTION invitation_lookup(p_token_hash TEXT)
RETURNS TABLE (id UUID, tenant_id UUID, email CITEXT, role TEXT, expires_at TIMESTAMPTZ, accepted_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT i.id, i.tenant_id, i.email, i.role, i.expires_at, i.accepted_at FROM invitations i WHERE i.token_hash = p_token_hash $$;

-- A Stripe webhook names a customer, not a tenant. We create every customer
-- ourselves and store its id, so this is the trusted way back to the tenant.
CREATE FUNCTION billing_tenant_for_customer(p_customer_id TEXT)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT s.tenant_id FROM subscriptions s WHERE s.stripe_customer_id = p_customer_id $$;

REVOKE ALL ON FUNCTION auth_find_user(CITEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION invitation_lookup(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing_tenant_for_customer(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_user(CITEXT) TO app_user;
GRANT EXECUTE ON FUNCTION invitation_lookup(TEXT) TO app_user;
GRANT EXECUTE ON FUNCTION billing_tenant_for_customer(TEXT) TO app_user;

-- Privileges for the runtime role ----------------------------------------------

GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, memberships, projects, invitations, subscriptions, stripe_events TO app_user;
-- password_hash is write-only for the API: it can set it but never read it back.
GRANT SELECT (id, email, name, created_at) ON users TO app_user;
GRANT INSERT (id, email, name, password_hash) ON users TO app_user;
GRANT UPDATE (name, password_hash) ON users TO app_user;
-- Audit log: insert and read only.
GRANT SELECT, INSERT ON audit_logs TO app_user;
GRANT USAGE ON SEQUENCE audit_logs_id_seq TO app_user;
