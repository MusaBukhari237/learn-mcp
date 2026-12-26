# Step 14: Long-Running Work with Tasks — notes

Live server: https://learn-mcp-step-14.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

## What I built

`generate_sales_report` is now a task. A client that declares the Tasks extension (`io.modelcontextprotocol/tasks`) gets a task handle back at once. The handle is the report's run ID, which is also the Workflow instance ID. The client then uses `tasks/get` to follow it, `tasks/update` to answer its questions, and `tasks/cancel` to stop it. A finished task's `result` is the report, as the tool result a normal call would have returned.

A report is now a period of whole months (`from` and `to`, such as `2025-01` to `2026-06`, up to 60 months), not only a calendar year. If it covers more than twelve months, the task moves to `input_required` with an elicitation form that says the size ("18 months … about 50 orders"). The Workflow waits for the starter's answer. When the report is ready it waits again, and then an owner or admin is asked to approve it (the step 13 approval, now a task question).

Step 13's `start_sales_report`, `get_report_status` and `approve_report` still work unchanged for a client without Tasks. A client without Tasks that calls `generate_sales_report` gets the run ID and follows it with `get_report_status`, and a long period needs a second call with `confirmed: true` after the user agrees. A `TaskStatus` widget (steps checklist, then the finished report) is attached to `generate_sales_report` and `get_report_status`.

## Choices I made (and why)

- I restricted browser auth and OAuth metadata fetches, made verified invitation acceptance atomic, and merged concurrent settings and playbook updates in Postgres.
- I run D1 migration `0005_oauth_outbound_policy.sql` and Neon migration `0013_import_idempotency.sql`. I reuse one key per confirmed CSV import and stop a report if approval delivery fails.
- **The MCP SDK v2 has no Tasks runtime.** `@modelcontextprotocol/server` 2.4.0 refuses any `tools/call` result that is not `resultType: "complete"`, and it has no `tasks/*` handlers. So `src/tasks-gateway.ts` answers the four messages in front of the SDK (after the token and the membership check) and passes everything else through. The gateway only touches `tasks/get`, `tasks/update`, `tasks/cancel` and a `tools/call` of `generate_sales_report` from a client that declared the extension. I used the extension's own schemas (`@modelcontextprotocol/ext-tasks`, dev dependency) in the tests to check that what I send is valid on the wire.
- **The report row is the task.** No task state lives in memory or in a new store. `tasks/get` reads the `reports` row (under forced row-level security) and maps its phase to a status: queued, reading and calculating are `working`; a long report waiting for its starter is `input_required` for the starter; a report waiting for approval is `input_required` for an owner or admin and `working` for anyone else; published is `completed`; cancelled, refused and expired are `cancelled` with a reason; failed is `failed` with a JSON-RPC error. Any copy of the Worker can answer.
- **Authority is checked when a task is read, not only when the Workflow wakes.** `tasks/get` and `tasks/update` first check that the starter is still a member. If not, the task is cancelled with a clear reason and its Workflow run is terminated. The Workflow also waits for the confirmation in one-hour slices and re-checks the starter between them, so a removal is noticed even if nobody reads the task. A confirmation recorded before the removal is refused when the Workflow finally processes it.
- **Only the starter confirms; only an owner or admin approves.** The answers carry the same tenant envelope idea as step 13's approval events: recorded once with the request that gave them, matched by the Workflow against the row, a forged one ignored.
- **A task of another company, of another member, or one that was never a task is `Task not found`** (`-32602`), the same message for a missing ID, so an ID reveals nothing. Owners and admins can see and cancel any task of their own company, as they could read step 13 runs.
- **Cancel changes the row first, then terminates the run.** A Workflow step that is already running finds the report cancelled (every step checks the phase under a row lock) and does nothing. A cancelled report cannot be approved or published.
- Rejected: a Durable Object per task (the Workflow already is the durable state), `notifications/tasks` through `subscriptions/listen` (polling is the default and Claude polls), and keeping the task in a KV key.

## How to run it

Use Node 24.22.1. On this machine I set `TEMP` and `TMP` to `D:\DevCache\tmp`.

```sh
npm ci
npm run typecheck
npm test
```

`npm test` builds the widgets, then runs the Workers-runtime suite, the Postgres suite (PGlite with pgvector, real Postgres in WebAssembly, never skipped) and the widget suite. A serial command for a small machine: `npx vitest run --config vitest.postgres.config.ts --maxWorkers=1 --no-file-parallelism --pool=threads`. For a local Worker I use `.dev.vars` (from `.dev.vars.example`, with a fresh secret) and `npm run dev`. To try tasks by hand, point the MCP Inspector at `http://localhost:8787/mcp` and send `tasks/get` with the `Mcp-Name` header set to the task ID.

## Deploy

This step needs its own Worker `learn-mcp-step-14`, auth D1, settings KV, two Hyperdrive configs, a Neon branch, two import queues and the Workflow `learn-mcp-step-14-sales-report`. Nothing here was created.

```sh
neonctl branches create --project-id <project-id> --name step-14 --parent step-13
neonctl branches create --project-id <project-id> --name step-14-dev --parent step-14
neonctl connection-string step-14 --project-id <project-id> --database-name neondb --role-name neondb_owner
neonctl connection-string step-14 --project-id <project-id> --database-name stockroom_dedicated_1 --role-name neondb_owner
npm run db:migrate:all
npx cf auth login
npx cf d1 create --name learn-mcp-step-14-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create --title learn-mcp-step-14-settings
npx cf queues create --queue-name learn-mcp-step-14-order-imports
npx cf queues create --queue-name learn-mcp-step-14-order-imports-dlq
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

I set `STOCKROOM_TENANT_DATABASES` in ignored `.env` from the two owner URLs before `db:migrate:all`; it applies `0012_report_tasks.sql` (periods, `as_task`, confirmation columns, the new phases, `updated_at`) on top of step 13's data. On each branch I run `ALTER ROLE stockroom_step14_connector LOGIN;` and `\password stockroom_step14_connector` in owner `psql`, and use that role's URL in Hyperdrive. Two private Hyperdrive requests come from `hyperdrive.example.json` (`learn-mcp-step-14-neon`, `learn-mcp-step-14-neon-dedicated-1`), with the direct Neon host and caching off. Then the two Hyperdrive IDs and the D1 and KV IDs go in `cloudflare.config.ts`, the HTTPS `BETTER_AUTH_URL` is set, and a fresh secret goes in the ignored `.dev.vars.production`.

```sh
npm run deploy -- --secrets-file .dev.vars.production
npx cf workflows instances list --workflow-name learn-mcp-step-14-sales-report
npx cf workflows instances get "<TASK_ID>" --workflow-name learn-mcp-step-14-sales-report
```

After signing in I seed a company as in step 13 (`npm run db:seed -- "<org-id>" demo-harbor`). A task's ID is a Workflow instance ID, so the second command above shows the run behind any task.

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Task handle, `tasks/get`, `tasks/update`, `tasks/cancel`, Workflow-backed | `src/tasks-gateway.ts`, `src/tasks.ts`, `test/tenancy/tasks.pg.test.ts` (wire shapes checked with the extension's own schemas) |
| Fallback for clients without Tasks | `generate_sales_report` plain path and the step 13 tools; tests "gives a client without the extension the plain tool" and "keeps the step 13 tools working" |
| Progress, cancellation, `input_required` confirmation | Status messages per phase (`reportStateText`), cancel test ("terminates the Workflow run …"), the long-report tests |
| TaskStatus widget | `widgets/src/tasks.tsx`, `widgets/test/task.test.tsx`, a11y and bundle tests |
| Tenant isolation: a foreign task ID is refused by `tasks/get` and cancel | "answers a foreign task ID exactly as it answers an unknown one, for every method" (also `tasks/update`) |
| Authority at run time: removal while `input_required` cancels the task | "cancels a task that waits for input when its starter has left" and "stops the Workflow itself between waits …" |
| Deployed `/mcp`, Claude and ChatGPT screenshots, tag, form | Deployed and pushed, see Live check. The rest is pending. |
| Reflection | Pending, in my own words. |

## Tests

On Node 24.22.1, `npm run typecheck` and `npm test` passed with `VITEST_MAX_WORKERS=1`. The full suite ran **88 Workers-runtime, 262 Postgres and 113 widget tests (463 total)**. This step originally added 26 Postgres tests for tasks, 4 Worker tests for the gateway at the door (401 without a token, 403 after removal, discovery, error shapes) and 21 for the widget (8 on its behaviour, 8 accessibility checks and 5 bundle checks).

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 28 tools listed. 36 of 36 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 17 of 17 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; queue finished: 2 saved, 1 refused; report started; Workflow waits for approval; Harbor cannot read the report; approved; report published; tool call became a task; task can be followed; Harbor cannot follow it.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

The company comes only from the verified token. Every task method goes through the same tenant context and `withCompany` as the tools, so row-level security (forced, `USING` and `WITH CHECK` on `app.tenant_id`) keeps the read to one company, and each query also filters on `org_id`. A task is also tied to its starter: a member sees only their own tasks, an owner or admin sees the company's. Tests: foreign IDs for `tasks/get`, `tasks/update` and `tasks/cancel` from the other shared company and from the dedicated-database company, another member of the same company, a task ID used with the report tools of another company, two companies asking for the same months, forged confirmation events (another company, user, request or confirmation ID), and the data-matrix and privilege suites, which include the new columns.

## Client support

The server is live, but no client has been tested yet. From the [extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix) as I fetched it on 13 December 2026: **Tasks is listed for Claude (web) and Claude Code, and not for Claude Desktop or ChatGPT.** So I expect a task in claude.ai, and the fallback tools in Claude Desktop and ChatGPT. I will test each and record it here with `claude.png` and `chatgpt.png`.

Not built: `notifications/tasks` (a client opts in through `subscriptions/listen` with task IDs; polling is the default), and `tasks/list` and `tasks/result`, which are not part of the 2026-07-28 extension (the result is inside `tasks/get`). The advertised `ttlMs` is seven days; the rows are not deleted.

## Build findings

- **Finding:** a task does not need a store of its own when the job already has a durable row and a Workflow. The status is a read, and the ID is the key.
- **Problem and fix:** the SDK would not return a task from a tool call, and I found that by reading its result checks, not its docs, so I put a small gateway in front of it. Then my first tests failed because the step 11 write limit (20 a minute) counted every task I started, so I moved the test clock on.
- **Open question:** how a client resumes a task after a restart, and how `subscriptions/listen` could push status instead of polling.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
