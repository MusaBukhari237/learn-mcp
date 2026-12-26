# Step 13: Durable Jobs with Cloudflare Workflows — notes

Live server: https://learn-mcp-step-13.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

## What I built

`start_sales_report` queues a calendar-year sales report and returns a run ID. `get_report_status` follows the run and returns the published summary. `approve_report` sends an approval to a waiting run for a current company owner or admin. A report includes total sales and order count, monthly totals and the five highest product and customer totals. Neon also keeps the full breakdown by ID. Publication makes the summary available to authorized readers over MCP.

`GenerateSalesReport` runs in the same Worker as `/mcp`. The copied queues, drafts, search, widgets, and skills still use this step's resources and data.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes, kept DCR without outbound callbacks, and capped approved HTTPS metadata at 64 KiB and five seconds.
I accept invitations in one D1 transaction after the operator verifies the mailbox, and merge partial settings and playbook updates in Postgres.

- The Workflow saves each named step's result. It reads orders using a date and order-ID cursor in pages of 200. The scan uses a single repeatable-read Neon transaction so each page sees the same orders. I cap one run at 50,000 orders to bound the transaction and return a clear failure when the cap is exceeded.
- The page totals and the phase change commit together. If a successful commit loses its reply, the next attempt sees the new phase and skips the scan. Calculating the short summary is a read. Saving it and publishing it both check the phase under a row lock. Each database step can retry up to three times with exponential backoff.
- `step.waitForEvent` puts the run to sleep until a recorded approval arrives, up to 24 hours. It uses no Worker CPU while waiting. I use a short `step.sleep` after the approval event to demonstrate a durable pause before publish. The publish step re-reads both the approver's role and the starter's membership in D1. A late or forged event cannot supply authority.
- I keep a UUID for each confirmed CSV import so I can retry with the same key and identical CSV if the first response is lost.
- The starter and company admins can read a run. Members can't read a coworker's run or approve one. An admin can use a teammate's run ID in the same company to approve it. Status gives a safe error rather than a database error or stack trace.
- `start_sales_report` can retry an uncertain creation with the same run ID. Cloudflare skips an existing ID when using `createBatch`. I record the approver and approval ID in Neon before sending the event. If delivery fails, I record the reason and stop the run so a late event cannot publish. If a request stops before sending the event, another admin's attempt also stops the run if the former approver has lost authority. The user can start a fresh report.

## How to run it

Use Node 24.22.1. On this machine I set `TEMP` and `TMP` to `D:\DevCache\tmp`.

```sh
npm ci
npm run typecheck
npm run build:widgets
npm test
```

The Postgres suite uses PGlite with pgvector. A serial command for a memory-constrained machine is `npx vitest run --config vitest.postgres.config.ts --maxWorkers=1 --no-file-parallelism --pool=threads`.

For a local Worker I use `.dev.vars` with a fresh secret, two Hyperdrive dev connection strings, and D1 migrations applied with `--local`. I can set `STOCKROOM_DEV_EMBEDDER=test` to use the deterministic embedder. I run `npm run dev` and connect the MCP Inspector to `http://localhost:8787/mcp` over Streamable HTTP.

## Deploy

I need a new Worker, auth D1, settings KV, shared and dedicated Hyperdrive configs, a Neon branch and two queues. The Worker deploy binds the `learn-mcp-step-13-sales-report` Workflow and creates its `UserState` SQLite namespace. The Workers AI binding needs no ID.

```sh
neonctl branches create --project-id <project-id> --name step-13 --parent step-12
neonctl branches create --project-id <project-id> --name step-13-dev --parent step-13
neonctl connection-string step-13 --project-id <project-id> --database-name neondb --role-name neondb_owner
neonctl connection-string step-13 --project-id <project-id> --database-name stockroom_dedicated_1 --role-name neondb_owner
npm run db:migrate:all
npx cf auth login
npx cf d1 create --name learn-mcp-step-13-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create --title learn-mcp-step-13-settings
npx cf queues create --queue-name learn-mcp-step-13-order-imports
npx cf queues create --queue-name learn-mcp-step-13-order-imports-dlq
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

I set `STOCKROOM_TENANT_DATABASES` in ignored `.env` from the two owner URLs before `db:migrate:all`. I repeat on the dev branch with its own URLs. The command applies `0011_sales_reports.sql`, `0012_import_idempotency.sql` and the connector privileges. In owner `psql` on each branch I run `ALTER ROLE stockroom_step13_connector LOGIN;` and `\password stockroom_step13_connector`. Connector URLs go in Hyperdrive and the local development environment.

I make two private Hyperdrive requests from `hyperdrive.example.json` (shared name `learn-mcp-step-13-neon`, dedicated `learn-mcp-step-13-neon-dedicated-1`) with the matching direct Neon host and database and caching disabled. PowerShell takes `--body (Get-Content hyperdrive.json -Raw)`. I put the two Hyperdrive IDs and the D1 and KV IDs in `cloudflare.config.ts`. I set the HTTPS `BETTER_AUTH_URL` and add a fresh secret to the ignored `.dev.vars.production` file.

```sh
npm run deploy -- --secrets-file .dev.vars.production
npx cf workflows instances list --workflow-name learn-mcp-step-13-sales-report
npx cf workflows instances get "<RUN_ID>" --workflow-name learn-mcp-step-13-sales-report
npx cf durable-objects namespaces list
```

After signing in I get the new company ID from D1's `organization` table and use `npm run db:seed -- "<org-id>" demo-harbor` with the shared database owner URL. For a dedicated company I register its ID with tier `enterprise` and binding `HYPERDRIVE_DEDICATED_1` in D1 `tenants` and seed `demo-ridge` with the dedicated owner URL. The report for 2026 then has sales data.

For the invitation demo, I use a test account whose mailbox a Stockroom operator has independently verified. The operator records that check in this step's D1 database before the invitee opens the link. I follow the operator-assisted verification procedure in [Step 07 notes](../step-07-multi-tenancy/NOTES.md#deploy).

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Step code and placeholder config | Source and lockfile in this folder. `.dev.vars.example`, `.env.example` and `hyperdrive.example.json` contain placeholders. |
| Read pages, calculate, save and publish | `src/report-workflow.ts`, `src/report-run.ts`, `src/report-data.ts`, and the 425-order test in `test/tenancy/reports.pg.test.ts`. |
| Run retries and approval wait | Workflow runtime test and Postgres tests for a committed-scan replay and wait timeout. |
| Tenant isolation and authority | Report tests cover foreign IDs, unrelated members, a forged event and wrong envelope, starter removal during a scan, and starter or approver removal and approver demotion between approval and publish. The privilege and data matrix suites include both report tables. |
| Deployed `/mcp`, Claude and ChatGPT screenshots, push, tag and form | Deployed and pushed, see Live check. The rest is pending. |
| Reflection | Pending, in my own words. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 84 Worker, 235 Postgres and 92 widget tests (411 total) passed. The report tests include fault injection on the local Workflow binding and Postgres scenarios for paging, retries, scope and approval.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 27 tools listed. 36 of 36 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 14 of 14 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; queue finished: 2 saved, 1 refused; report started; Workflow waits for approval; Harbor cannot read the report; approved; report published.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

The initial request's verified `orgId`, `userId` and `requestId` travel with the year into the Workflow. The tenant router picks the database and forces the company filter in RLS. Job steps lock the report row using its run ID and the complete envelope. A run ID alone grants no access. The publish step uses the approver recorded for that run and reads the current D1 permissions immediately before changing the phase.

## Client support

All three actions are standard MCP tools. I will ask Claude and ChatGPT to start the 2026 sales report, note its run ID, and check until it is awaiting approval. I will sign in as a company owner or admin, explicitly confirm approval, and check that the status becomes published with totals. I will capture both clients' runs in `claude.png` and `chatgpt.png`.

## Build findings

- **Finding:** a persisted phase also tells a retried step that its last transaction committed.
- **Problem and fix:** the year needs several pages, but new orders can arrive while they are being read. I used a repeatable-read snapshot and stored only page totals in Postgres.
- **Open question:** how to expose the run to a client as an MCP Task.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
