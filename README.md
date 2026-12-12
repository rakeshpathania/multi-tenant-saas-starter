# Multi-tenant SaaS starter

A NestJS + PostgreSQL backend for a B2B SaaS product where **tenant isolation is enforced by the database, not by remembering a `WHERE` clause**. It ships with row-level security (RLS), role-based access control, an append-only audit log, team invitations, plan limits and Stripe subscription billing driven by verified, idempotent webhooks.

[![CI](https://github.com/rakeshpathania/multi-tenant-saas-starter/actions/workflows/ci.yml/badge.svg)](https://github.com/rakeshpathania/multi-tenant-saas-starter/actions/workflows/ci.yml)

## Live demo

**Link coming soon.** Once it's deployed, the demo URL opens a page that walks through two companies signing up and shows that neither can see the other's data. Billing is off in the demo.

It runs on free hosting, so it sleeps when idle and the first request can take up to a minute.

## What it shows

| Concern | How it's handled |
| --- | --- |
| Tenant isolation | Postgres RLS with `FORCE ROW LEVEL SECURITY` on every tenant table. The API connects as `app_user` (no superuser, no `BYPASSRLS`, owns nothing) and refuses to start otherwise. |
| Request scoping | One transaction per request. `set_config('app.tenant_id', …, true)` is local to that transaction, so a pooled connection never leaks a tenant into the next request. Repositories never filter on `tenant_id`. |
| Authorization | Owner, admin, member and viewer roles mapped to permissions, checked by a guard per route. Only an owner can grant or change the owner role, and a tenant can never lose its last owner. |
| Audit log | Written in the same transaction as the change it records. `app_user` can only `INSERT`/`SELECT`, and a trigger blocks `UPDATE`, `DELETE` and `TRUNCATE` even for the table owner. |
| Invitations | 256-bit tokens; only a SHA-256 hash is stored. Single use, expiring, and bound to the invited email. |
| Billing | Stripe Checkout and the customer portal. Webhooks are signature-checked on the raw body, deduplicated by event id, applied in order of `event.created`, and mapped to the tenant through the customer id we created. |
| Plan limits | Free, Pro and Business limits on projects and seats, counted under a row lock so concurrent requests can't overshoot. |

## Architecture

```mermaid
flowchart LR
  C[Client] -->|Bearer JWT + x-tenant-id| G[AuthGuard → TenantGuard<br/>membership + permission]
  G --> I[TenantTransactionInterceptor<br/>BEGIN; set_config app.user_id, app.tenant_id]
  I --> H[Controllers / services<br/>plain SQL, no tenant filters]
  H --> PG[(PostgreSQL<br/>RLS policies)]
  S[Stripe] -->|signed webhook| W[Webhook controller<br/>verify → dedupe → apply]
  W --> PG
```

### Two database roles

| Role | Used by | Rights |
| --- | --- | --- |
| owner (e.g. `postgres`) | `npm run migrate` only | Owns the schema, runs migrations, sets `app_user`'s password from `APP_DB_PASSWORD`. |
| `app_user` | The API (`DATABASE_URL`) | `SELECT/INSERT/UPDATE/DELETE` on tenant tables, column-level rights on `users` (it can write `password_hash` but never read it), `INSERT/SELECT` on `audit_logs`, and `EXECUTE` on three narrow `SECURITY DEFINER` functions. |

The three `SECURITY DEFINER` functions are the only reads that cross the RLS boundary, each for a moment where no tenant context exists yet: finding a user by email at login, resolving an invitation token, and mapping a Stripe customer id back to its tenant.

### What the policies look like

```sql
CREATE POLICY tenant_isolation ON projects FOR ALL
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
```

So a handler can be written like this, and still only ever touch the caller's tenant:

```ts
await this.db.query(`SELECT ${COLUMNS} FROM projects WHERE id = $1`, [id]);
```

## Run it

```bash
docker compose up --build
```

This starts Postgres, runs the migration as the owner role, and starts the API as `app_user` on <http://localhost:3000>. Billing stays off until you add Stripe test keys to `.env` (see `.env.example`).

Try it:

```bash
curl -s -XPOST localhost:3000/auth/signup -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","name":"Ana","password":"<choose-a-password>","tenantName":"Acme"}'
# → { userId, tenantId, accessToken }

curl -s -XPOST localhost:3000/projects \
  -H "authorization: Bearer $TOKEN" -H "x-tenant-id: $TENANT" \
  -H 'content-type: application/json' -d '{"name":"Website"}'
```

### Without Docker

```bash
npm ci
cp .env.example .env              # fill in the two database URLs and JWT_SECRET
npm run migrate:dev               # as the owner role
npm run dev                       # as app_user
```

## API

All routes except the demo page, signup, login, health and the Stripe webhook need `Authorization: Bearer <token>`. Tenant routes also need `x-tenant-id`.

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/` (demo page with examples) | public |
| POST | `/auth/signup`, `/auth/login` | public |
| GET | `/me` (user and their tenants) | signed in |
| POST | `/tenants` (create another tenant) | signed in |
| GET / PATCH | `/tenant` | `tenant:read` / `tenant:update` |
| GET / POST | `/projects` | `projects:read` / `projects:write` |
| GET / PATCH / DELETE | `/projects/:id` | `projects:read` / `projects:write` / `projects:delete` |
| GET | `/members` | `members:read` |
| PATCH | `/members/:userId` (change role) | `members:manage` |
| DELETE | `/members/:userId` (remove, or leave yourself) | `members:manage`, or self |
| GET / POST / DELETE | `/invitations` | `members:manage` |
| POST | `/invitations/accept` | signed in, invited email |
| GET | `/audit-logs?limit=&before=` | `audit:read` |
| GET | `/billing/subscription` | `billing:read` |
| POST | `/billing/checkout`, `/billing/portal` | `billing:manage` |
| POST | `/webhooks/stripe` | Stripe signature |

| Permission | owner | admin | member | viewer |
| --- | :-: | :-: | :-: | :-: |
| read tenant, projects, members | ✓ | ✓ | ✓ | ✓ |
| create and edit projects | ✓ | ✓ | ✓ | |
| delete projects, manage members, rename tenant, read audit log and billing | ✓ | ✓ | | |
| change the plan | ✓ | | | |

## Stripe billing

1. `POST /billing/checkout {"plan":"pro"}` creates one Stripe customer per tenant (under a row lock, with an idempotency key) and returns a Checkout URL.
2. Stripe sends `customer.subscription.*`, `checkout.session.completed` and `invoice.payment_failed` to `/webhooks/stripe`.
3. Each event is verified against the raw body with `STRIPE_WEBHOOK_SECRET`, recorded in `stripe_events` (a repeat is answered `duplicate` and changes nothing), and applied only if it is newer than the last event applied, because Stripe doesn't guarantee order.
4. The tenant's effective plan is the subscribed plan while the status is `active`, `trialing` or `past_due` (a grace period while Stripe retries the card), and `free` otherwise. Downgrading keeps existing data and blocks new projects or seats above the limit.

To try it locally, use Stripe test mode and the Stripe CLI: `stripe listen --forward-to localhost:3000/webhooks/stripe`. Tests never call Stripe: the client is replaced with a fake, and webhook payloads are signed with `Stripe.webhooks.generateTestHeaderString`.

## Tests

```bash
npm test            # unit: permissions, password hashing, config, plans, tokens
npm run test:e2e    # needs Postgres; creates its own database (E2E_ADMIN_URL)
```

The e2e suite (22 tests) runs the real app against Postgres and checks, among other things:

- a user of tenant B gets 403 for tenant A and 404 for tenant A's rows by id;
- connected directly as `app_user` with no `WHERE` clause, tenant tables look empty without a tenant set, another tenant's rows can't be read or updated, and inserting a row for another tenant fails with a row-level security error;
- `password_hash` can't be selected by the API role;
- the startup check rejects a superuser connection;
- every role gets exactly its permissions, an admin can't touch owners, and the last owner can't leave or be demoted;
- invitations work once, only for the invited email, and not after expiry;
- the audit log rolls back with a failed change and can't be edited even by its owner;
- a bad webhook signature is rejected, duplicates and out-of-order events change nothing, and plan limits follow the subscription.

## Project layout

```
src/
  database/      migrations, runner, Db (per-request transaction via AsyncLocalStorage)
  auth/          signup, login, JWT guard, scrypt password hashing
  tenancy/       roles and permissions, TenantGuard, transaction interceptor, /tenant
  projects/      sample tenant resource with plan limits
  members/       role changes, removal, last-owner rule
  invitations/   create, list, revoke, accept
  audit/         audit service and /audit-logs
  billing/       plans, Stripe checkout and portal, webhook handling
test/
  unit/  e2e/
```

## Adding a tenant table

1. Add a `tenant_id UUID NOT NULL DEFAULT app_current_tenant() REFERENCES tenants(id)` column.
2. `ENABLE` and `FORCE ROW LEVEL SECURITY`, and add the `tenant_isolation` policy.
3. `GRANT` the rights `app_user` needs. Nothing is granted by default.
4. Add an e2e check that another tenant can't see the rows.

## Deploy your own demo

The repo includes a [Render Blueprint](render.yaml) for a free deployment: one web service on Render and a free Postgres database on [Neon](https://neon.com).

1. On Neon, create a project (region AWS US East to match the Blueprint). Copy the owner's connection string with **connection pooling turned off**; the migration runner holds a session-level advisory lock, which a transaction pooler can't keep.
2. On Render, choose **New > Blueprint**, connect this repository and paste the Neon string as `MIGRATION_DATABASE_URL` when asked.
3. Render generates `APP_DB_PASSWORD` and `JWT_SECRET`. On start, the migration creates `app_user` with that password, and the API connects as `app_user`, so the row-level security policies apply exactly as they do locally.

| Variable | Demo value | Why |
| --- | --- | --- |
| `MIGRATION_DATABASE_URL` | Neon owner URL | Used only by the migration. |
| `APP_DB_PASSWORD` | generated | When `DATABASE_URL` is unset, the API connects to the same database as `app_user` with this password. |
| `JWT_SECRET` | generated | |
| `APP_URL` | unset | Falls back to `RENDER_EXTERNAL_URL`, which Render sets. |
| Stripe keys | unset | Billing routes answer `503` until you add test keys. |

## Production notes

- Put login and signup behind rate limiting, and add email verification before trusting an address for invitations.
- Invitations return the token in the API response so the flow can be tried without email; send it by email in a real deployment.
- Stripe calls happen inside the request transaction. That keeps the code simple; at high volume, move them out and reconcile with webhooks.
- Rotate `JWT_SECRET` and keep tokens short-lived, or add refresh tokens.

## License

MIT
