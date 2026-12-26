# Step 06: Production data tools on Neon: Hyperdrive, writes and row-level security — notes

Live server: https://learn-mcp-step-06.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

## What I built

I took the step 05 sales server and made its database access production-ready.

- The Worker reaches Neon only through a Hyperdrive binding (`HYPERDRIVE`). There is no connection string secret any more.
- Three new tools: `list_orders` (filters and cursor pagination), `get_sales_summary` (by month, product or customer) and `create_order` (validated, one transaction).
- Every business table has forced row-level security. The server connects as a least-privilege role, `stockroom_step06_connector`.
- One helper, `forTenant`, opens a transaction, sets the company with `set_config('app.tenant_id', $1, true)` and runs the tool's queries. Every tool goes through it.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes and closed the raw company and invitation APIs. I kept DCR for older clients and limited outbound metadata to the approved HTTPS endpoints, 64 KiB and five seconds.

- **Two roles.** The Neon owner runs migrations and seeds. The connector can only `SELECT` the business tables and `INSERT` into `orders` and `order_items`. It is created in a SQL migration with `NOLOGIN NOINHERIT NOBYPASSRLS`, because a role made in the Neon console joins `neon_superuser` and bypasses every policy. A password is set by hand afterwards.
- **A repeatable `db/connector.sql`.** A Neon child branch copies the parent's roles and grants. After each migration the runner revokes the earlier step's connector role and grants the current one, and it fails if the connector has `BYPASSRLS`, inheritance or any membership.
- **`ENABLE` and `FORCE` on all six tables**, one policy for all roles with `USING` and the same `WITH CHECK` on `org_id = current_setting('app.tenant_id', true)`. A query with no company set sees nothing, because the setting is then null. I revoked `TRUNCATE` from the owner and `PUBLIC`, because row-level security does not apply to it.
- **Cursor pagination on `(ordered_on, order_id)`** with a keyset comparison, not `OFFSET`. Pages stay stable while orders are added. A page is at most 30 orders.
- **`create_order` copies the current catalog price** into `order_items.unit_price_cents`, as designed in step 05, and inserts the header and lines in one transaction. A missing customer or product (mine or another company's) gives the same error, so it cannot be used to probe other companies.
- **Hyperdrive with query caching off.** A cached result is keyed on the query text. Two companies running the same text would share it, and the company is set inside the transaction, not in the text.
- **`pg` over Hyperdrive's connection string**, one short-lived client per tool call. Nothing is kept in the Worker between requests.

## How to run it

Use Node 24 (I used 24.22.1, installed on D: with NVM, because the installed Node 22.14 is below the Cloudflare CLI's range). Run from this folder.

```sh
npm ci
npm run typecheck
npm test                   # Worker tests (Miniflare) and the Postgres tests (PGlite)
npm run test:postgres      # only the Postgres tests
npx cf d1 migrations apply 00000000-0000-4000-8000-000000000006 --dir ./migrations --local
```

The Postgres tests run real Postgres in WebAssembly (PGlite). They apply all the migrations, create the connector role and run as that role, so row-level security is really tested. They are never skipped and need no Docker or Neon account.

For a live local Worker, copy `.dev.vars.example` to `.dev.vars` with a fresh `BETTER_AUTH_SECRET`, copy `.env.example` to `.env`, and set `STOCKROOM_DEV_DATABASE_URL` in your shell to the dev branch's connector URL (the config passes it to the Hyperdrive binding as its local connection string). Then `npm run dev -- --port 8787` and open MCP Inspector at `http://localhost:8787/mcp`.

## Deploy

Nothing is deployed. I did not create any cloud resource. These are the commands I will run, in this order. Use the same Neon project as step 05.

```sh
# 1. Neon branches: production branch for this step from step 05, and a dev branch from it
neonctl branches create --project-id <project-id> --name step-06 --parent step-05
neonctl branches create --project-id <project-id> --name step-06-dev --parent step-06
neonctl connection-string step-06 --project-id <project-id> --database-name neondb --role-name neondb_owner      # owner URL
neonctl connection-string step-06-dev --project-id <project-id> --database-name neondb --role-name neondb_owner

# 2. Migrations (set STOCKROOM_OWNER_URL in .env to each branch's owner URL in turn)
npm run db:migrate

# 3. Give the connector a login and a password (in the owner psql session of each branch)
neonctl psql <step-06-or-step-06-dev> --project-id <project-id> --database-name neondb --role-name neondb_owner
#   ALTER ROLE stockroom_step06_connector LOGIN;
#   \password stockroom_step06_connector

# 4. Auth database for this step
npx cf auth login
npx cf d1 create learn-mcp-step-06-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
```

**Hyperdrive.** I copy `hyperdrive.example.json` to the git-ignored `hyperdrive.json`, put the production branch's direct (not pooled) Neon host and the connector's password in it, and run this in my own terminal. It has `"caching": { "disabled": true }`.

```sh
npx cf hyperdrive create --body "$(cat hyperdrive.json)"      # PowerShell: --body (Get-Content hyperdrive.json -Raw)
```

Then I put the printed ID in `cloudflare.config.ts` (`HYPERDRIVE`), the D1 ID in `AUTH_DB`, and the Worker's HTTPS origin in `BETTER_AUTH_URL`. Then I delete `hyperdrive.json`, put a new `BETTER_AUTH_SECRET` in the ignored `.dev.vars.production`, and run `npx cf deploy --secrets-file .dev.vars.production`.

Seed my company with `npm run db:seed -- "<organization-id>" demo-harbor` and a second test company with `demo-ridge`.

**Checking the requests went through Hyperdrive:** `npx cf hyperdrive get <hyperdrive-id>` shows caching is disabled, and the Hyperdrive page of the Cloudflare dashboard shows query and connection counts rising after I page through orders in Claude.

**Prompts to try in both clients:** "List my 10 newest orders", "Show the next page", "Orders for customer harbor-customer in March", "Summarize revenue by month", "Record an order of 3 harbor-tape for harbor-customer dated today", "Record an order for a product that does not exist" (must be refused, recoverable).

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Code in this folder, no secrets | `.dev.vars.example`, `.env.example` and `hyperdrive.example.json` hold placeholders only. `.gitignore` covers `.dev.vars`, `.env` and `hyperdrive.json`. |
| Deployed, `/mcp` works | Yes. See Live check. |
| RLS forced on every business table, no BYPASSRLS | `test/postgres/privileges.test.ts` reads `rolbypassrls`, `relrowsecurity`, `relforcerowsecurity`, the policy text, truncate rights, SECURITY DEFINER functions and views. |
| Data matrix and query check catch each planted bug | `test/postgres/matrix.test.ts` (see Tenant isolation). |
| Claude and ChatGPT with screenshots | Pending: `claude.png` and `chatgpt.png` from signed-in accounts. |
| Reflection | Pending, in my own words. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 39 Worker and 22 Postgres tests (61 total) passed.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 7 tools listed. 18 of 18 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 4 of 4 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

The company comes only from the verified token, and membership is re-read from D1 on every request (unchanged from step 04). No tool input names a company or user: the three new tools use strict schemas, and a test sends `orgId` and `userId` to each and expects an error.

Inside Postgres:

- `forTenant` (in `src/db.ts`) is the only place a tool query runs. It sets the company for one transaction only.
- Every query in `src/` also filters on `org_id`. `test/postgres/queries.test.ts` fails if a SQL string that touches a business table has no `org_id`.
- Foreign keys include `org_id`, so a row cannot point at another company's row.

Which check catches which bug (I planted each one and watched it fail):

| Planted bug | Caught by |
| --- | --- |
| A policy with `WITH CHECK (true)`: one company inserts an order for another | the data matrix (the cross-company insert probe) |
| The company set for the session instead of the transaction: the next request on the connection sees it | the data matrix (a request with no company after a warm-up request) |
| A tool query with no `org_id` in its `WHERE` | **only** the query check. Row-level security still hides the other company's rows, so the matrix sees nothing wrong. The query check runs every route as the database owner, which skips row-level security, and finds the other company's values. The source check in `queries.test.ts` finds it too. |

## Build findings

- **Finding:** Row-level security is a second guard, not a replacement for the `WHERE org_id`. A tool query that forgets the filter looks correct under row-level security, so I need a check that does not rely on it.
- **Problem and fix:** My first cross-company insert probe used `INSERT ... SELECT` from the other company's rows. Under row-level security that selects nothing, so the planted `WITH CHECK (true)` bug was not caught. I switched to literal rows. A second trap: PGlite rejects extra bind parameters, so the probe swallowed an error and reported a pass.
- **Open question:** How Postgres decides which policy applies when there are several, and how a dedicated database per company changes migrations.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
