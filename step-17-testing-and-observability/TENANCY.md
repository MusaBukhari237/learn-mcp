# Tenancy decision record

Stockroom's server serves many companies from one deployment. This page records how their data is kept apart, why, and how I proved it.

## The three isolation models

| | Shared tables + row-level security (pool) | Schema per company (bridge) | Database per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | Policy in the database on every row. One bug in a query is caught by the policy, but a missing policy on one table is a leak. | Strong by default: a query only sees its schema, until someone forgets `search_path`. | Strongest: a different database, role and password. A misrouted request finds no company's rows at all. |
| **Cost** | Lowest. One database, one connection pool. | Medium. Thousands of schemas bloat the catalog. | Highest. Each Neon database or project is its own compute and storage, plus one Hyperdrive config each. |
| **Migrations** | One run. | One run per schema. | One run per database, and one that fails halfway leaves some companies behind. |
| **Noisy neighbour** | Likely. One company's heavy report slows the others. | Same pool, same problem. | None. A dedicated database has its own compute. |
| **Backups and restore** | A whole-database restore covers everyone, so restoring one company means copying its rows out. | Dump one schema. | Restore or branch one company alone. |
| **Compliance** | Hard to promise "your data is never next to anyone else's". | Same. | Easy to promise, and to prove with a separate connection string. |
| **Fit** | Many small companies on a shared plan. | Few dozen mid-size companies. | A few large customers who pay for it or must comply. |

## Decision

- **Shared tier (default): shared tables with forced row-level security** (step 6). Stockroom's many small distributors share the plan. Every business row has `org_id`. The company is set for one transaction with `set_config('app.tenant_id', $1, true)`, and every query also filters on `org_id`.
- **Enterprise tier: a dedicated Neon database** behind its own Hyperdrive config, for the large retailer that insists on it. It carries the same schema, the same migrations, the same policies and the same queries. Row-level security stays on inside it, so even a misrouted request sees nothing.
- **Schema per company: rejected.** It has the cost and migration pain of the database model without its isolation story, and Neon makes a database cheap enough for the few companies that need one.

The two tiers use the same code. A **tenant router** (`src/tenant-router.ts`) is the only place that picks a database. Tools receive a `withCompany(...)` function and never see the tier, the binding or the connection string.

## Where the tenant comes from

1. The user picks a company when they connect. The choice is signed into the token (`stockroom_org_id`). A token speaks for one company for its whole life; there is no switch-company tool (`list_my_companies` tells the user to reconnect).
2. On **every** request, the Worker reads the user's membership, role and the company's tier from D1 (`getPrincipal`, primary database). A removed member gets a 403 on the next call with the token they already hold, and a demoted admin loses admin tools on the next call.
3. The result is the tenant context `{ orgId, userId, role, tier, databaseBinding, requestId }`. It is built once and passed to every handler. No tool takes a company or user ID as input, and the strict schemas reject one.

The registry of tiers is the `tenants` table in the auth database (D1), because the server must know the tier before it can open any business database. A company with no row is on the shared tier. A CHECK constraint stops a row from naming the shared binding or a non-Hyperdrive binding.

## Everything that carries the company

| Thing | How it carries the company |
| --- | --- |
| Postgres rows | `org_id` column, in every primary and foreign key, plus forced row-level security |
| Workers KV | keys built by `tenantKey(ctx, ...)`: `org:<orgId>:settings` |
| Durable Object names (step 11) | `tenantObjectName(ctx)`: `org:<orgId>:user:<userId>`, or `org:<orgId>` for company-wide state. The `UserState` object (one per user) holds that user's draft order and write-call count. Its name comes only from the verified tenant context: no draft tool takes a user or company, and the same user ID in two companies reaches two different objects. The draft is saved to Neon only through the tenant router when it is submitted |
| Queue messages | `TenantEnvelope` `{ orgId, userId, requestId }`. The import consumer validates it and checks all three parts against the stored job. It reads the starter's current membership and role before saving each order. |
| Workflow params and approval events | Each step matches the run's `TenantEnvelope` against its saved report. Approval events carry the approver's own `TenantEnvelope` and a recorded approval ID. Publication checks both identities again in D1. |
| Tasks (step 14) | A task ID is a report run ID, so it is never a key of its own. `tasks/get`, `tasks/update` and `tasks/cancel` read the report through the caller's own tenant context and forced row-level security: the company comes only from the verified token, and a task of another company, of another member (for a non-admin), or one that was never a task is answered as `Task not found`, the same as an unknown ID. Only the person who started a task can confirm it, only an owner or admin can approve it, and the starter's membership is checked again whenever the task is read or answered. |
| Events (step 15) | Each event is a row of `event_outbox` with `org_id`, written in the transaction of the change that caused it, under forced row-level security. `events/poll`, `list_recent_events` and delivery read it through the caller's own tenant context, so a cursor or an event ID of another company finds nothing. Webhook subscriptions live in one Durable Object for each company, named `org:<orgId>` from the verified company, and each belongs to the user who made it. A queue message is `{ tenant: { orgId, userId (the subscriber), requestId (the request that caused the event) }, eventId, subscriptionId }`; the consumer re-reads the subscriber's membership from D1, re-validates the callback URL and loads the event through the company's own database before it sends anything. |
| Confirmations (step 16) | A destructive tool's `requestState` and token are sealed with HMAC and bound to `org`, `user`, the tool and a digest of its arguments, with an expiry and a single-use nonce. The nonce is spent in the user's own Durable Object (`org:<orgId>:user:<userId>`). A confirmation replayed by another user of the same company, or by a user of another company, fails the seal's binding before any of our code runs, and fails our own check again if it did not. |
| Audit log (step 16) | `audit_log` has `org_id` in its key, forced row-level security, and a connector role that can add and read rows and never change one. `list_audit_log` reads it through the caller's own tenant context, so an admin sees only their own company's calls. |
| Import idempotency keys (step 16) | A key is unique per `(org_id, user_id, idempotency_key)`, so the same key from two people, or two companies, is two imports. |
| Logs | the server logs only fixed messages with no company data or rows. Later steps will start log fields with the company, using the same helper |
| Cached results | the settings cache is per company. Nothing else is cached. Every MCP result (including the widget pages) is marked `cacheScope: "private"` by the SDK, so no shared cache keeps one company's answer for another |
| Skills (step 10) | the shared `monthly-sales-review` skill is the same bytes for everyone and holds no company data. The `company-playbook` skill is built per request from the caller's own row in `company_playbooks` (forced row-level security), at an address that is the same for every company, so a client can never name another company's. Every skills result is `cacheScope: "private"` with no time to live |
| Widget screens | the widget holds no data. It draws the structured result of a tool call and calls tools back through the host, so the tenant context decides what it can see and do |

`tenantKey` refuses a part with a colon, so a key part can never reach into another company's namespace. The settings cache expires after 60 seconds (KV's minimum) and is cleared when an admin changes the settings, so a change shows everywhere within a minute at most.

The MCP resources are the three `ui://` widget pages (step 9) and the two skills (step 10). The widget pages are code, with no data in them, and they are the same bytes for every company (a test reads each page as every company and searches it for every company's names). Everything a widget shows arrives later, in a tool result, through the host, and every call a widget makes (`list_orders` for the next page, `create_order` from the form) goes back to this server as the signed-in user, so it passes through the tenant context like any other call. A resource that holds company data takes the company from the tenant context and is returned with `cacheScope: "private"`: that is how step 10's `company-playbook` skill works (`skill://` resources, served through the SDK's Skills extension with the company chosen by the token, never by the address).

## Members and invitations

- `invite_member` and `remove_member` are for owners and admins only. They write through Better Auth's database adapter, after checking the caller's role themselves, because the organization plugin's own endpoints expect a signed-in browser session, not this connector's OAuth token.
- The server **sends no email**. `invite_member` returns a link and the admin gives it to the person. The link carries the invitation ID, which is long and random.
- The invitee opens the link while signed in on this server's page, and joins only if the signed-in account has a verified email that matches the invited one (case-insensitive). The invitation is single use and expires in two days. Every refusal gives the same message.
- The Worker does not deliver verification mail. The operator verifies mailbox ownership separately and records it in D1 before the invitee opens the link (`npm run auth:verify-email -- <address>` prints the statement). **Step 16:** Better Auth's own invitation and organization endpoints are no longer reachable over HTTP (`src/auth-routes.ts`), so the Stockroom page is the only way in, and acceptance is one atomic D1 batch that re-reads the verification flag, the expiry, the email and the role at the moment of acceptance.
- Removing a member deletes the membership row. Because membership is re-read on every request, they lose access on their next call. An admin cannot remove an owner, nobody can remove themselves, and the last owner cannot be removed.

## Per-company single sign-on

Not built (the step marks it optional). It would use Better Auth's SSO plugin to link one company's OIDC provider to its organization, so staff who sign in through it land in that company as members. The difference from step 4 is that step 4 had one sign-in for everyone, and here each company's provider would be attached to its own organization record.

## How I proved it

The cross-tenant suite is `test/tenancy/` plus the data matrix in `test/postgres/`. It runs on real Postgres (PGlite, WebAssembly) as the `NOBYPASSRLS` connector role, through the real tools and the real router, with a shared database holding two companies and a dedicated database holding a third. See NOTES.md for the numbers.

| Attempt | Where it is tried |
| --- | --- |
| Read another company's orders, summaries, questions, designs or schema, in both directions across all three companies | `cross-tenant.pg.test.ts` |
| Guess another company's customer, product or order IDs as filters | `cross-tenant.pg.test.ts` |
| Create an order using another company's customer or product | `cross-tenant.pg.test.ts` |
| Change another company's settings; read its cache key | `cross-tenant.pg.test.ts` |
| Send `orgId`, `org_id`, `userId`, `tenant` or `tier` as tool input to any tool | `cross-tenant.pg.test.ts` |
| A query with its `WHERE` clause removed | `data-matrix.pg.test.ts` (row-level security still blocks it) |
| A request with no company set, on both databases | `data-matrix.pg.test.ts`, `test/postgres/matrix.test.ts` |
| A shared company routed to the dedicated database, and the reverse | `cross-tenant.pg.test.ts` |
| A missing or wrong database binding | `helpers.pg.test.ts`, `cross-tenant.pg.test.ts` |
| Read another company's customers, products or orders on the table, the chart or the order form; count its orders with its IDs as filters | `widgets.pg.test.ts` |
| Send the order form's request with another company's customer or product (as an edited browser request would) | `widgets.pg.test.ts` |
| Find any company's data inside a `ui://` page, or get a different page as another company | `widgets.pg.test.ts`, `index.test.ts` |
| List, get or read another company's playbook through `skills/list`, `skills/get`, `resources/read`, or by guessing its address | `skills.pg.test.ts` |
| Get a playbook, or the skills list, cached publicly; or the shared skill with company data in it | `skills.pg.test.ts` |
| Change another company's playbook, or change one as a member; put a company or user ID in the playbook tools | `skills.pg.test.ts`, `cross-tenant.pg.test.ts` |
| Type text into the playbook that escapes its quotes and becomes an instruction | `playbook.test.ts`, `skills.pg.test.ts` |
| Switch to a company the user does not belong to | `company-tools.test.ts` |
| Use a token after being removed | `company-tools.test.ts`, `index.test.ts` |
| Invite or accept as the wrong person, twice, after expiry, from another origin | `company-tools.test.ts` |
| Replay another person's, or another company's, confirmation of a destructive tool | `confirmations.pg.test.ts`, `security.test.ts` |
| Read another company's audit entries; rewrite the audit log | `audit.pg.test.ts` |
| Reuse an import's idempotency key across people or companies; read or retry another's import by key | `hardening.pg.test.ts` |
| Reach the auth library's roster, organization-existence or raw invitation endpoints over HTTP | `security.test.ts` |
| Register an OAuth client that makes the server call a private address | `security.test.ts`, `client-metadata.test.ts` |
| Use a token for another audience, issuer, client or company; use a read-only token to write | `security.test.ts` |
| Put an instruction in a customer, product, policy or display name, and have a tool act on it | `injection.pg.test.ts`, `security.test.ts` |
| Migrations missing on one tenant database | `migrations.pg.test.ts` |

Every attempt must fail, and the suite fails if one succeeds. The planted bugs from step 6 (a `WITH CHECK (true)` policy, a session-level tenant setting, a query without `org_id`) are still in the matrix tests and still caught.
