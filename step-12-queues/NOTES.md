# Step 12: Background Work with Queues — notes

Live server: https://learn-mcp-step-12.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

## What I built

`bulk_import_orders` takes pasted CSV and returns an import ID. It accepts one order with one product per row and permits up to 500 rows or 24,000 UTF-8 bytes. It requires an owner or admin. `get_import_status` works for the starter and shows saved and failed counts, plus the first ten failed data rows and their reasons. Row numbers start at one after the header.

The Worker stores the import and pending rows in Neon, then sends a message for each group of up to 50 rows. The main and dead-letter consumers run in the same Worker as `/mcp`. Search, widgets, skills and draft orders carry forward.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes, kept DCR without outbound callbacks, and capped approved HTTPS metadata at 64 KiB and five seconds.
I accept invitations in one D1 transaction after the operator verifies the mailbox, and merge partial settings and playbook updates in Postgres.

- A Queue lets the tool return once delivery is confirmed. The Worker processes the rows later and Cloudflare can deliver a message more than once. I store the row outcome in the transaction that creates the order. Each delivery locks the import and skips rows already recorded, including rows saved before a crash.
- Messages carry the tenant envelope, import ID and first row. The consumer reads the actual fields from Neon and matches the stored starter and original request ID before doing any work. I clear the input fields as soon as a row reaches a final state.
- A bad date, quantity, or company-specific customer or product is a row failure. I use a savepoint to roll back any partial order in that case. A temporary database failure retries the message. The main queue allows four delayed retries. Cloudflare groups up to five messages or waits up to two seconds to dispatch. The dead-letter consumer marks pending rows as failed and has its own retry budget.
- I keep a UUID for each confirmed CSV import. I retry a lost or uncertain result with the original key and identical CSV. I can also retry by import ID once I have it. Reusing the key with changed CSV is refused.
- File Uploads is an MCP extension draft. Once a client supports it, I would authorize an upload and issue a short-lived pre-signed R2 URL under the company's `org:<orgId>:` key. The tool would take the upload reference, verify ownership and use the same bounded import logic. This build takes text.

## How to run it

Use Node 24.22.1. On this machine I set `TEMP` and `TMP` to `D:\DevCache\tmp`.

```sh
npm ci
npm run typecheck
npm run build:widgets
npm test
```

The Postgres tests use PGlite with pgvector, a connector role and forced RLS, with no Docker or remote Neon connection. On a machine with limited memory I run the same Node suite with `npx vitest run --config vitest.postgres.config.ts --maxWorkers=1 --no-file-parallelism --pool=threads`.

For local MCP Inspector, copy `.dev.vars.example` into `.dev.vars` and set a fresh secret. Export the two local Hyperdrive connection strings from the dev branch, optionally set `STOCKROOM_DEV_EMBEDDER=test`, apply D1 migrations with `--local` and run `npm run dev`. Connect to `http://localhost:8787/mcp` over Streamable HTTP. The seeded demo business records must belong to the ID of the signed-in company.

## Deploy

I need a new Worker, auth D1, settings KV, shared and dedicated Hyperdrive configs, a Neon branch and the two queues. Deploy creates the SQLite `UserState` namespace. The Workers AI binding needs no ID.

```sh
neonctl branches create --project-id <project-id> --name step-12 --parent step-11
neonctl branches create --project-id <project-id> --name step-12-dev --parent step-12
neonctl connection-string step-12 --project-id <project-id> --database-name neondb --role-name neondb_owner
neonctl connection-string step-12 --project-id <project-id> --database-name stockroom_dedicated_1 --role-name neondb_owner
npm run db:migrate:all
npx cf auth login
npx cf d1 create --name learn-mcp-step-12-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create --title learn-mcp-step-12-settings
npx cf queues create --queue-name learn-mcp-step-12-order-imports
npx cf queues create --queue-name learn-mcp-step-12-order-imports-dlq
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

I set `STOCKROOM_TENANT_DATABASES` in the ignored `.env` from the two owner URLs before `db:migrate:all`, then repeat on the dev branch with its own URLs. The command applies `0010_order_imports.sql` and `0011_import_idempotency.sql`, then grants rights to the step's connector. In owner `psql` on each branch I run `ALTER ROLE stockroom_step12_connector LOGIN;` and `\password stockroom_step12_connector`. I use connector URLs for Hyperdrive and local development.

I make two private Hyperdrive requests from `hyperdrive.example.json` (shared name `learn-mcp-step-12-neon`, dedicated `learn-mcp-step-12-neon-dedicated-1`). Each uses the corresponding direct Neon host and database, with caching disabled. In PowerShell I pass `--body (Get-Content hyperdrive.json -Raw)`. I put the two returned IDs plus D1 and KV IDs in `cloudflare.config.ts`, set the HTTPS `BETTER_AUTH_URL`, and place a fresh secret in the ignored `.dev.vars.production` file.

```sh
npm run deploy -- --secrets-file .dev.vars.production
npx cf queues metrics get "<ORDER_IMPORTS_QUEUE_ID>"
npx cf queues metrics get "<ORDER_IMPORTS_DLQ_ID>"
npx cf durable-objects namespaces list
```

After signing in, I get the new organization ID from the `organization` table in D1. I seed it with `STOCKROOM_OWNER_URL` set to the shared branch owner and `npm run db:seed -- "<org-id>" demo-harbor`. For a dedicated company I first insert `(org_id, 'enterprise', 'HYPERDRIVE_DEDICATED_1')` into the D1 `tenants` table, then seed `demo-ridge` using the dedicated database's owner URL. The sample CSV is for the Harbor seed. I keep queue IDs for monitoring since the metrics command takes an ID.

For the invitation demo, I use a test account whose mailbox a Stockroom operator has independently verified. The operator records that check in this step's D1 database before the invitee opens the link. I follow the operator-assisted verification procedure in [Step 07 notes](../step-07-multi-tenancy/NOTES.md#deploy).

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Step code and safe config | Source, lockfile and placeholder-only `.dev.vars.example`, `.env.example`, `hyperdrive.example.json` are in this folder. |
| Queue and dead-letter behavior | `cloudflare.config.ts`, `src/import-consumer.ts` and `test/import-consumer.test.ts`. |
| Failed rows and retry safety | `test/tenancy/imports.pg.test.ts` and `examples/order-import.csv`. |
| Tenant isolation and run-time authority | Import tests cover a foreign envelope, a foreign owner, unavailable cross-company references, and removal and demotion during a batch. The privilege and data matrix suites include both import tables. |
| Deployed `/mcp`, Claude and ChatGPT screenshots, push, tag and form | Deployed and pushed, see Live check. The rest is pending. |
| Reflection | Pending, in my own words. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 83 Worker, 226 Postgres and 92 widget tests (401 total) passed. The suite includes the import regressions, both queue handlers and the inherited write limit applied to the import tool.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 24 tools listed. 36 of 36 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 9 of 9 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; queue finished: 2 saved, 1 refused.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

OAuth binds the company to the token. The import ID is matched against the company, starter and captured request ID. Status is scoped to the starter. A row with foreign customer or product IDs cannot resolve those records. The tenant router sets RLS for one Neon transaction. The consumer checks current D1 membership and role per row from the primary database. If rights are lost, it records the reason, closes the pending rows and leaves already committed orders intact.

## Client support

The import uses standard MCP tools. I will ask both clients to generate and keep an idempotency key before pasting `examples/order-import.csv` into `bulk_import_orders`, then to check the returned ID with `get_import_status` until finished. The expected status is one saved row and three failures. I will capture the import and status in `claude.png` and `chatgpt.png`. The inherited company playbook still has its tool fallback where Skills over MCP is unavailable.

## Build findings

- **Finding:** a successful order and its import-row receipt should be committed together.
- **Problem and fix:** a send failure does not tell me whether Cloudflare got the message. I made a retry reuse the exact stored import and envelope.
- **Open question:** how to give a client a scoped upload target for large files.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
