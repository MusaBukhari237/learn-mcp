# Step 07: Multi-tenant MCP servers and databases — notes

Live server: https://learn-mcp-step-07.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

The decision record, with the isolation-model comparison and the list of every attempt the tests make, is in [TENANCY.md](TENANCY.md).

## What I built

I made the step 06 sales server multi-tenant by design.

- **A tenant module** (`src/tenant.ts`). Once per request it resolves `{ orgId, userId, role, tier, databaseBinding, requestId }` from the verified token and a fresh read of the membership and tier in D1. Helpers `tenantKey()`, `tenantObjectName()` and a `TenantEnvelope` (with `openEnvelope()` to check one) are there for every later step.
- **A tenant router** (`src/tenant-router.ts`). Shared-tier companies go through the `HYPERDRIVE` binding and row-level security. An enterprise company goes through its own binding (`HYPERDRIVE_DEDICATED_1`), named in a new `tenants` table in D1, to its own Neon database. The same tool code runs on both and never sees the tier.
- **Migrations across every tenant database**: `npm run db:migrate:all` reads one JSON list of owner URLs and runs the same numbered migrations on each.
- **Company tools**: `list_my_companies`, `get_company_settings`, `update_company_settings` (admin only, KV cache under `org:<orgId>:settings`), `invite_member` and `remove_member` (admin only), plus the old `list_company_members`.
- **An invitation page** (`/accept-invitation`) where the invitee joins while signed in.
- **A cross-tenant suite** in `test/tenancy/`, on top of the step 06 data matrix.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes, kept DCR without outbound callbacks, and capped approved HTTPS metadata at 64 KiB and five seconds.
I accept invitations in one D1 transaction after the operator verifies the mailbox, and merge partial settings updates in Postgres.

- **Shared tables with forced RLS for most companies, a dedicated Neon database for an enterprise tier.** I rejected schema per company: it has the migration cost of the database model and weaker isolation. The comparison is in TENANCY.md.
- **The tier registry is in D1, not Neon.** The server has to know the tier before it can open a business database, and D1 is already read on every request for membership. One query returns role and tier together.
- **A binding name in the registry, not a connection string.** A CHECK constraint in D1 and a pattern in the Worker both limit it to `HYPERDRIVE_[A-Z0-9_]+` and never plain `HYPERDRIVE`. A wrong name fails closed with a generic error.
- **The dedicated database keeps row-level security and the `org_id` filters.** The queries are identical, so a misrouted request sees nothing. A test sends a shared company to the dedicated database and the reverse.
- **No tool takes a company or user ID.** Members are named by email. Strict schemas reject any extra key, and a test sends `orgId`, `org_id`, `userId`, `tenant` and `tier` to all eight data tools.
- **Invitations without email.** The admin shares the link, and the invitee signs in with a verified email matching the invitation. The Stockroom page checks this before showing the invitation, and D1 checks it again while granting membership.
- **Writes through Better Auth's database adapter** (`auth.$context.adapter`), after the tool checks the caller's role, because the organization plugin's endpoints need a browser session, not this connector's token.
- **Tests inject the database.** `buildServer()` takes a `withCompany` function, so the cross-tenant suite can run the real tools against PGlite through an in-memory MCP client. Miniflare cannot reach PGlite, so the D1 and OAuth tests stay in the Worker project.
- **Demo data per database.** Migration 0001 seeds only the demo companies named in `stockroom.demo_orgs`, so a dedicated database holds only its own company. Without the setting it seeds both, as before.

## How to run it

Node 24 (I used 24.22.1, installed on D: with NVM). From this folder:

```sh
npm ci
npm run typecheck
npm test                  # Worker tests in Miniflare, then Postgres and tenancy tests in PGlite
npm run test:postgres     # only the PGlite tests (test/postgres and test/tenancy/*.pg.test.ts)
npx cf d1 migrations apply 00000000-0000-4000-8000-000000000007 --dir ./migrations --local
```

Files ending `.pg.test.ts` run in Node against real Postgres in WebAssembly (PGlite) as the connector role, with no Docker or account. They are never skipped. The other files run in the Workers runtime.

For a live local Worker: copy `.dev.vars.example` to `.dev.vars` (fresh `BETTER_AUTH_SECRET`), copy `.env.example` to `.env`, export `STOCKROOM_DEV_DATABASE_URL` and `STOCKROOM_DEV_DEDICATED_1_DATABASE_URL`, then `npm run dev -- --port 8787` and connect MCP Inspector to `http://localhost:8787/mcp`.

## Deploy

Nothing is deployed and I created no cloud resource. Placeholder IDs are in `cloudflare.config.ts`. The commands I will run:

```sh
# 1. Neon: branches for this step, and a separate database for the enterprise company
neonctl branches create --project-id <project-id> --name step-07 --parent step-06
neonctl databases create --project-id <project-id> --branch step-07 --name stockroom_dedicated_1 --owner-name neondb_owner
neonctl branches create --project-id <project-id> --name step-07-dev --parent step-07
neonctl connection-string step-07 --project-id <project-id> --database-name neondb --role-name neondb_owner
neonctl connection-string step-07 --project-id <project-id> --database-name stockroom_dedicated_1 --role-name neondb_owner
neonctl connection-string step-07-dev --project-id <project-id> --database-name neondb --role-name neondb_owner
neonctl connection-string step-07-dev --project-id <project-id> --database-name stockroom_dedicated_1 --role-name neondb_owner

# 2. Migrations on every tenant database (owner URLs in .env as STOCKROOM_TENANT_DATABASES)
npm run db:migrate:all   # once per branch, with that branch's pair of owner URLs

# 3. Connector login, once per branch, in an owner psql session (it applies to both databases)
neonctl psql <step-07-or-step-07-dev> --project-id <project-id> --database-name neondb --role-name neondb_owner
#   ALTER ROLE stockroom_step07_connector LOGIN;
#   \password stockroom_step07_connector

# 4. Cloudflare resources for this step
npx cf auth login
npx cf d1 create learn-mcp-step-07-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create learn-mcp-step-07-settings
```

**Two Hyperdrive configs, caching off.** I copy `hyperdrive.example.json` to the git-ignored `hyperdrive.json` twice: once for `neondb` and once for `stockroom_dedicated_1` (change `name` and `database`; use the direct Neon host). Each time I run, in my own terminal, `npx cf hyperdrive create --body "$(cat hyperdrive.json)"` (PowerShell: `--body (Get-Content hyperdrive.json -Raw)`), then delete the file. The first ID goes in `HYPERDRIVE`, the second in `HYPERDRIVE_DEDICATED_1`, the D1 ID in `AUTH_DB` and the KV ID in `SETTINGS_KV`, all in `cloudflare.config.ts`. Then set `BETTER_AUTH_URL` to the Worker's HTTPS origin and deploy with a fresh `BETTER_AUTH_SECRET` in the ignored `.dev.vars.production`: `npx cf deploy --secrets-file .dev.vars.production`.

**Making a company enterprise.** After its first sign-in I look up its organization ID and register the tier:

```sh
npx cf d1 query "<D1_DATABASE_ID>" --sql "SELECT id, name FROM organization"
npx cf d1 query "<D1_DATABASE_ID>" --sql "INSERT INTO tenants (org_id, tier, database_binding) VALUES ('<org-id>', 'enterprise', 'HYPERDRIVE_DEDICATED_1')"
```

Then I seed its data into the dedicated database only, with that database's owner URL as `STOCKROOM_OWNER_URL`: `npm run db:seed -- "<org-id>" demo-ridge`. A shared company is seeded the same way against `neondb`. The shared branch still holds the step 05 demo companies as demo data.

For the invitation demo, verify the invitee's mailbox through an existing
trusted channel first. In the operator's D1 console, record that check on
the exact account with `UPDATE "user" SET "emailVerified" = 1 WHERE id =
'<verified-user-id>' AND email = '<verified-email>';`. The Worker sends
no verification or invitation mail. The invitee then opens the admin's link.

**Which database a company's queries reached.** `npx cf hyperdrive get <id>` on each config, and the Hyperdrive page of the dashboard: after the enterprise user lists orders, query counts rise on the dedicated config only; after a shared user does, on the shared one. A second check is the row count of a new order: `create_order` as the enterprise user adds a row to `stockroom_dedicated_1` and none to `neondb`.

**Prompts to try, as two users in different companies:** "Which companies am I in?", "List my 5 newest orders", "Show my company settings", "Change the currency to EUR" (refused for a member, accepted for an admin), "Invite someone@example.com as a member" (admin), "List orders for customer <an ID from the other company>" (finds nothing), then disconnect and reconnect and choose the second company. I will test the company picker on the deployed server with a user who belongs to two companies, because it can loop once deployed.

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Code in this folder, no secrets | `.dev.vars.example`, `.env.example` and `hyperdrive.example.json` hold placeholders. `.gitignore` covers `.dev.vars`, `.env` and `hyperdrive.json`. |
| Deployed, `/mcp` works | Yes. See Live check. |
| TENANCY.md | [TENANCY.md](TENANCY.md): comparison, decision, attempts and results. |
| Cross-tenant suite for a shared-tier and a dedicated-tier company, no tool takes a company or user ID | `test/tenancy/cross-tenant.pg.test.ts` (three companies, both tiers), `data-matrix.pg.test.ts`, `company-tools.test.ts`. |
| Claude and ChatGPT with screenshots | Pending: `claude.png` and `chatgpt.png` from signed-in accounts. |
| Reflection | Pending, in my own words. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 57 Worker and 83 Postgres tests (140 total) passed.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 12 tools listed. 22 of 22 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 4 of 4 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

- **Where the company comes from:** the signed token, chosen when the user connects. Role and tier are re-read from D1 on every request.
- **What enforces it:** the tenant router picks the database. Inside it, forced row-level security (`USING` and `WITH CHECK` on `app.tenant_id`) and an `org_id` filter in every query. The connector role has `NOBYPASSRLS` and no `TRUNCATE`.
- **Which tests prove it:** `cross-tenant.pg.test.ts` runs three companies against each other through every tool, with guessed IDs, cross-company orders, settings and cache keys, and extra input keys. `data-matrix.pg.test.ts` and the step 06 matrix cover raw tables, a missing `WHERE` and a request with no company. `company-tools.test.ts` covers switching to a company you do not belong to, removal, and the invitation flow.
- **Not covered:** MCP resources and prompts. This server has none since step 03.

## Build findings

- **Finding:** A dedicated database is not a reason to drop the tenant checks. I kept the same queries and policies in both, and the misrouting test showed why: a wrong binding then returns nothing instead of someone else's rows.
- **Problem and fix:** My first CHECK on the `tenants` table let `enterprise` with a NULL binding through, because a NULL makes a CHECK pass. A test that tried to insert it caught that, and I added `IS NOT NULL`. Two more snags in the tests: the step 06 matrix crashed when a company had no rows in the dedicated database, because it looked up sample IDs that were not there, and running ten PGlite files at once timed out one migration test, so I capped the workers and raised the timeouts. I also gave the second shared company its own IDs, because copying the first one would make a leak between them invisible.
- **Open question:** How to move an existing company from the shared database to a dedicated one without downtime, and how Better Auth's SSO plugin attaches a provider to one organization.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
