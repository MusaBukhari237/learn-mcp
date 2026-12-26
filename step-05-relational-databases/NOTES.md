# Step 05: Relational databases and normal forms with Neon — notes

Live server: https://learn-mcp-step-05.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

## What I built

I replaced the notes store with a Stockroom sales database. D1 still
handles sign-in, company selection and membership. The sales connector
runs three read-only tools against Postgres. The demo has a full year of
orders for Harbor Clinics and Ridge Grocers, with different IDs and cities.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes and closed the raw company and invitation APIs. I kept DCR for older clients and limited outbound metadata to the approved HTTPS endpoints, 64 KiB and five seconds.

- In the import, `product_ids`, `product_names`, `category_names`,
  `quantities` and `prices_cents` have bundled cells. Migration 0002
  aligns and splits those cells into one value per column and one line per
  product. That is 1NF.
- `ordered_on` and the customer fields depend on the order key
  `(org_id, order_id)`, a subset of the line key. Migration 0003 moves
  them to order headers for 2NF.
- `customer_name`, `email` and `city` depend on the customer ID. Product
  names belong with products and category names belong with categories.
  Migration 0004 separates those facts for 3NF. It keeps
  `order_items.unit_price_cents` because the price paid is a different
  fact from today's catalog price.
- I used integer cents for prices and Postgres bigint or numeric for
  sums. The tool sends amounts as decimal strings so JSON keeps the
  exact result.
- `db/anomalies.sql` shows the same customer in two source cities, why a
  customer without an order cannot be stored, and which products lose
  their only source records when their last orders are removed.

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    ORDERS ||--o{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : sold_as
    CATEGORIES ||--o{ PRODUCTS : classifies
    CUSTOMERS {
        text org_id PK
        text customer_id PK
    }
    ORDERS {
        text org_id PK, FK
        text order_id PK
        text customer_id FK
    }
    ORDER_ITEMS {
        text org_id PK, FK
        text order_id PK, FK
        int line_no PK
        text product_id FK
        int unit_price_cents
    }
    PRODUCTS {
        text org_id PK, FK
        text product_id PK
        text category_id FK
    }
    CATEGORIES {
        text org_id PK
        text category_id PK
    }
```

## How to run it

Use Node 24. Run the commands from this step's folder.

```sh
npm ci
npm run typecheck
npm test
npm run test:postgres
npx cf d1 migrations apply 00000000-0000-4000-8000-000000000005 --dir ./migrations --local
```

The full suite runs Worker auth in Miniflare and the actual SQL in
in-memory PGlite. A live local Worker needs the dev branch described below.
Copy `.dev.vars.example` to `.dev.vars`, generate a fresh
`BETTER_AUTH_SECRET` with `openssl rand -base64 32`, and set
`DATABASE_URL` to the dev connector URL. Run `npm run dev -- --port 8787`
and connect MCP Inspector over Streamable HTTP at `http://localhost:8787/mcp`.

## Deploy

Create a Neon project, the production branch and a child branch for local
development. The commands below assume the default Neon database is
`neondb` and assumes the owner role is `neondb_owner`.

```sh
neonctl login
neonctl projects create --name stockroom-bootcamp
neonctl branches create --project-id <project-id> --name step-05
neonctl branches create --project-id <project-id> --name step-05-dev --parent step-05
neonctl connection-string step-05 --project-id <project-id> --database-name neondb --role-name neondb_owner
neonctl connection-string step-05-dev --project-id <project-id> --database-name neondb --role-name neondb_owner
```

In your terminal, save the selected branch's owner URL as
`STOCKROOM_OWNER_URL` in `.env`. Run these commands separately for both
branches, using the matching owner URL each time.

```sh
npm run db:migrate
neonctl psql <step-05-or-step-05-dev> --project-id <project-id> --database-name neondb --role-name neondb_owner
```

In the owner psql session, run
`ALTER ROLE stockroom_step05_connector LOGIN;` and then
`\password stockroom_step05_connector`. Repeat for the dev branch using its owner session. Use the direct Neon host for each branch, and build
its connection URL with the connector username, URL-encoded password,
`neondb` and `?sslmode=verify-full`.

```sh
npx cf auth login
npx cf d1 create learn-mcp-step-05-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
```

Put that D1 ID in `cloudflare.config.ts` and set the canonical production
`BETTER_AUTH_URL` to the HTTPS origin of Worker `learn-mcp-step-05`.
For the first deploy, put a freshly generated `BETTER_AUTH_SECRET` and
the production connector's `DATABASE_URL` in the ignored
`.dev.vars.production`. On an existing deployment, update the secret
interactively instead.

```sh
npx cf deploy --secrets-file .dev.vars.production
npx cf workers secrets update DATABASE_URL --worker learn-mcp-step-05 --type secret_text
```

After signing in, look up your own organization ID in the auth database.
Run `npm run db:seed -- "<organization-id>" demo-harbor` with the matching
owner URL in `.env`. For a second test company use `demo-ridge`.

In both clients, connect to the deployed `/mcp` and choose the seeded
company. Ask it to explain the sales schema, give January revenue, rank
products, find repeat buyers, and explain how the raw spreadsheet gave
one customer two cities.

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Fork sync, code and push | Step code pushed and fork synced with upstream on 13 December 2026. |
| No secrets | `.dev.vars.example` has placeholders. The private URLs go in ignored files or Worker secrets. |
| Live Worker and URL | URL above. See Live check. |
| Migrations | `db/migrations`, `npm run db:migrate` and PGlite tests. Applied to this step's Neon branch. |
| Normalization and ER diagram | Walkthrough and diagram above. |
| Claude and ChatGPT plus screenshots | Use the prompts above and save `claude.png` and `chatgpt.png` after live checks. |
| Reflection, tag and submission | Reflection pending. Tag and form update pending. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 35 Worker and 5 Postgres tests (40 total) passed.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 4 tools listed. 12 of 12 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

Better Auth verifies the token. The current membership is read from
primary D1 before dispatch. Every sales query binds that company as a
parameter, and composite foreign keys prevent cross-company references.
`describe_schema` returns the public schema contract without business rows.
This step uses a read-only connector and a read-only transaction. Database
row-level policies arrive in the production-data stage.

## Build findings

- **Finding:** Normalization makes the grouping rule explicit. The normalized revenue query joins to the customer's one recorded city.
- **Problem and fix:** One spreadsheet cell contained multiple products. I split parallel cells by position before creating stable line numbers.
- **Open question:** I want to see the database refuse a query when the company is missing, even if I forget the filter.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
