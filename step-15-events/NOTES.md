# Step 15: Events — notes

Live server: https://learn-mcp-step-15.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___  
Defence video: pending

## What I built

Two events, `order.created` (order ID, total in minor units, the customer's business name, the order date) and `sales.threshold_reached` (month, total, target), delivered through the Events extension (`io.modelcontextprotocol/events`) by **poll** and by **webhook**:

- `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe`, answered in `src/events-gateway.ts`.
- Every event is written to an **outbox** table (`event_outbox`) in the same transaction as the order that caused it, by every path that saves an order: `create_order`, `submit_draft` and the CSV import. A rolled-back order leaves no event, and a committed order cannot lose one.
- A publisher turns unpublished events into **queue messages**, one for each (event, subscriber), right after the order is saved and again from a schedule that runs every six hours. A consumer sends one signed POST for one message. A slow or broken client slows only its own message, and `create_order` never contacts a webhook.
- `list_recent_events` is the fallback for a client without the extension: the same events, newest first, with a cursor to pass as `after` next time.
- `examples/event-flow.md` shows how an event leads the model to a report task and to a screen. `examples/webhook-receiver.ts` is a small receiver for trying webhooks.

Not offered: **push** (`events/stream`). A Worker answers one request and goes away, and a stream would hold one open for each subscriber. Both event types say `delivery: ["poll", "webhook"]`, so a client does not try it.

## Choices I made (and why)

- I restricted browser auth and OAuth metadata fetches, made verified invitation acceptance atomic, and merged concurrent settings and playbook updates in Postgres.
- I run D1 migration `0005_oauth_outbound_policy.sql` and Neon migration `0014_import_idempotency.sql`. I reuse one key per confirmed CSV import and stop a report if approval delivery fails.
- **Where subscriptions live: one Durable Object for each company** (`CompanyEvents`, named `org:<orgId>` from the verified company), not each user's `UserState`. An event belongs to the company, and the publisher must find every member who listens for it. With a per-user object it would have to know which users to ask, and so keep a second index of subscribers. With one company object it asks one place. The cost is that one object holds every member's subscriptions, so I capped them (five for a user, fifty for a company), and each subscription belongs to the user who made it (a user can only unsubscribe or refresh their own, and the delivery message names the user it is for).
- **Where "the target was already announced" lives: in Postgres, not in a Durable Object.** The announcement is a row with a unique key (`threshold:<month>:<target>`), written in the order's own transaction. A Durable Object cannot join that transaction, so it could mark a month as announced for an order that then rolled back, or miss it. The unique key also makes two orders at the same moment announce once. A changed target announces again if the month is over it.
- **The rule is "the month is at or over the target", not "this order crossed it".** Two orders at the same moment may each see only their own part, so neither would see the crossing. The rule with the unique key never misses it.
- **Poll is gap-free by `(txid, seq)`.** An event gets a sequence number when it is inserted, but its transaction may commit later than a newer one. A client whose cursor passed the newer event would never see the older one. So a poll returns only rows whose transaction number is below the oldest transaction still running (`pg_snapshot_xmin`), in `(txid, seq)` order, and the cursor is that pair. Two tests cover it: the cursor and paging tests, and a test that a row of an open transaction is not settled. I could not test two overlapping connections, because PGlite has one. A long-running unrelated transaction would delay events, never lose them. Replay is limited to seven days, and an older cursor gets `truncated: true`.
- **The outbox is the source of truth, and the queue is only delivery.** Publishing claims rows with `FOR UPDATE SKIP LOCKED`, sends the batch, then marks them published, in one transaction. If the send fails nothing is marked, and the schedule or the next order tries again. Delivery is at least once, so every delivery has a message ID (`webhook-id`) made from the subscription and the event, the same on every retry, which is what a receiver dedupes on.
- **Webhooks follow the extension's profile.** The client supplies the secret (`whsec_` and 24 to 64 bytes). Deliveries are signed the Standard Webhooks way (HMAC-SHA256 over `id.timestamp.body`, new timestamp on each attempt). A first subscribe to a URL runs the **verification handshake**: the server POSTs a signed challenge, and the endpoint must echo it in a 2xx body, compared in constant time. It is cached for a day for that user and URL.
- **I check the URL myself, and again at delivery.** https only, the standard port, no credentials, no fragment, a hostname with a dot and a real top-level name (not `.local`, `.internal` and the like), and an IP address only if it is public, in any spelling (the URL parser turns `2130706433` and `0x7f.1` into `127.0.0.1` before I look). A redirect is a failure and is never followed. I cannot resolve DNS in a Worker, so a name that points at a private address is not caught here. Cloudflare's own network does not let a Worker reach one, but I did not rely on that for the checks above.
- **Authority at delivery.** The consumer reads the subscriber's membership from D1 right before sending. If the subscriber has left, the delivery is dropped and their subscriptions are removed. Their later events are not queued. The cron path has no person behind it: it only reads unpublished events and marks them published, and the connector role can change nothing else about an event (a column-level grant on `published_at`, tested).
- **Payloads are small.** IDs, an amount, a business name and a date. No address, e-mail or phone. The text of a customer name is data, so `list_recent_events` quotes it.
- Rejected: push by holding a stream; a per-user object for subscriptions; the `outbox` read through a cursor on `seq` alone; sending the webhook inside `create_order`.
- Secrets: a subscription's secret is stored in the company object (platform-encrypted storage), is only used to sign, and is never returned or logged.

## How to run it

Use Node 24.22.1. On this machine I set `TEMP` and `TMP` to `D:\DevCache\tmp`.

```sh
npm ci
npm run typecheck
npm test
```

`npm test` builds the widgets, then runs the Workers-runtime suite, the Postgres suite (PGlite with pgvector, never skipped) and the widget suite. A serial command for a small machine: `npx vitest run --config vitest.postgres.config.ts --maxWorkers=1 --no-file-parallelism --pool=threads`. For a local Worker I use `.dev.vars` (from `.dev.vars.example`) and `npm run dev`.

To try the events by hand (locally or deployed), with an access token from the OAuth flow:

```sh
# 1. Start a poll "from now" and keep the cursor.
curl -s "$MCP_URL" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -H "mcp-protocol-version: 2026-07-28" -H "mcp-method: events/poll" \
  -d '{"jsonrpc":"2.0","id":1,"method":"events/poll","params":{"name":"order.created","cursor":null}}'
# 2. Save an order (create_order from Claude, or the order form), then poll again with the cursor.
# 3. For sales.threshold_reached: update_company_playbook with a small monthlyTargetCents, then save an order in that month.
```

## Deploy

This step needs its own Worker `learn-mcp-step-15`, auth D1, settings KV, two Hyperdrive configs, a Neon branch, **four queues** (imports and events, each with a dead-letter queue), the Workflow `learn-mcp-step-15-sales-report`, and the two Durable Object classes (`UserState`, `CompanyEvents`), which the deploy creates. A cron trigger (`*/5 * * * *`) runs the outbox sweep. Nothing here was created.

```sh
neonctl branches create --project-id <project-id> --name step-15 --parent step-14
neonctl branches create --project-id <project-id> --name step-15-dev --parent step-15
neonctl connection-string step-15 --project-id <project-id> --database-name neondb --role-name neondb_owner
neonctl connection-string step-15 --project-id <project-id> --database-name stockroom_dedicated_1 --role-name neondb_owner
npm run db:migrate:all
npx cf auth login
npx cf d1 create --name learn-mcp-step-15-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create --title learn-mcp-step-15-settings
npx cf queues create --queue-name learn-mcp-step-15-order-imports
npx cf queues create --queue-name learn-mcp-step-15-order-imports-dlq
npx cf queues create --queue-name learn-mcp-step-15-events
npx cf queues create --queue-name learn-mcp-step-15-events-dlq
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

I set `STOCKROOM_TENANT_DATABASES` in ignored `.env` from the two owner URLs before `db:migrate:all`; it applies `0013_event_outbox.sql` on top of step 14's data and re-runs the connector grants (insert on `event_outbox`, and update on `published_at` only). On each branch I run `ALTER ROLE stockroom_step15_connector LOGIN;` and `\password stockroom_step15_connector` in owner `psql`, and use that role's URL in Hyperdrive. Two private Hyperdrive requests come from `hyperdrive.example.json` (`learn-mcp-step-15-neon`, `learn-mcp-step-15-neon-dedicated-1`), with the direct Neon host and caching off. The two Hyperdrive IDs and the D1 and KV IDs go in `cloudflare.config.ts`, the HTTPS `BETTER_AUTH_URL` is set, and a fresh secret goes in the ignored `.dev.vars.production`.

```sh
npm run deploy -- --secrets-file .dev.vars.production
npx cf queues list
npx cf durable-objects namespaces list
```

The outbox has no clean-up job: the connector role cannot delete from it. I would add an owner-run `DELETE … WHERE published_at < now() - interval '30 days'` if the table grew.

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Two events, small payloads, documented | `src/events-contracts.ts` (payload schemas, descriptors for `events/list`) |
| Written with the change (transactional outbox), published through a queue | `src/events-data.ts` (`emitOrderEvents`, `publishOutbox`), `src/order-data.ts`, tests "writes order.created … in the same transaction", "writes no event for an order that is rolled back", "keeps an event whose send failed …" |
| Subscriptions, threshold state, trade-off | `src/company-events-core.ts` and the choices above |
| Poll, webhook, no push; fallback tool | `src/events-gateway.ts`, `src/events-delivery.ts`, `src/events-tools.ts` |
| Webhook URL checks, no redirects, signature, handshake | `src/events-webhook.ts`; tests "refuses … as a callback and contacts nothing" (18 cases), "does not subscribe an endpoint that cannot prove it wants the events", "signs a delivery the Standard Webhooks way …" |
| Tenant isolation: events and subscriptions never cross companies | "never shows one company another's events, whatever cursor it sends", "never delivers one company's event to another company's subscriber", "keeps subscriptions apart by person and by company …", and the data-matrix and privilege suites, which include `event_outbox` |
| A duplicate delivery is ignored | "signs a delivery … with an ID that is the same on every retry"; a second publish sends nothing |
| Authority at run time | "drops a subscriber who left the company …", "checks the callback again at delivery time …" |
| Example flow with tasks and widgets | `examples/event-flow.md`; the hints in `list_recent_events` text |
| Deployed `/mcp`, Claude and ChatGPT screenshots, defence, tag, form | Deployed and pushed, see Live check. The rest is pending. |
| Reflection | Pending, in my own words. |

## Tests

From a clean `npm ci` on Node 24.22.1, `npm run typecheck` has no errors and `npm test` passed: **82 Workers-runtime, 304 Postgres and 113 widget tests (499 in all)**, with `VITEST_MAX_WORKERS=1` on this machine. The new ones are 47 Postgres tests for events, 1 privilege test, and 10 Worker tests (the gateway at the door, the queue consumer, the schedule, and the company Durable Object, including eviction and exact limits under 8 simultaneous calls).

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 29 tools listed. 38 of 38 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 19 of 19 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; queue finished: 2 saved, 1 refused; report started; Workflow waits for approval; Harbor cannot read the report; approved; report published; tool call became a task; task can be followed; Harbor cannot follow it; event types listed; the new orders were announced.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

The company comes only from the verified token. The outbox is under forced row-level security on `app.tenant_id`, and every query also filters on `org_id`. A poll cursor is only a position, so another company's cursor shows nothing of the caller's company, and the dedicated-database company reads its own database. The subscription object is named `org:<orgId>` from the verified company. A queue message carries `{ orgId, userId (the subscriber), requestId }` and the consumer re-checks the subscriber's membership, the subscription's owner, the callback URL and the event (read through the company's own database) before it sends. A message forged for company A that names company B's event or subscription finds nothing and sends nothing (tested both ways).

## Client support

The server is live, but no client has been tested yet. From the [extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix) as I fetched it on 13 December 2026: **Events is listed for ChatGPT as webhook only, and for no Claude client.** So I expect ChatGPT to be able to use the webhook mode, if it can reach a receiver, and Claude to use `list_recent_events`. I will test both and record it here with `claude.png` and `chatgpt.png`. The matrix says the Events extension is Beta and most client implementations track the draft, so I kept the fallback tool as the path that works today.

Not built: push (`events/stream`), `notifications/events/list_changed` (the list of event types does not change at run time), webhook replay from a cursor (a subscribe that supplies a cursor gets `truncated: true`, and a client catches up by polling), and the `.well-known/mcp-webhook-receiver.json` document check (I use the challenge handshake).

## Build findings

- **Finding:** an event that cannot be lost has to be written where the change is written. The queue only carries it.
- **Problem and fix:** a cursor on a sequence number alone can skip an event whose transaction commits late. I tied the cursor to the transaction number and let a poll see only finished transactions. My first delivery tests also failed because the order tool's write limit (20 a minute) counted every order I saved, so I gave the tests their own clock.
- **Open question:** how push streams could work on Workers, and whether a Durable Object alarm is a better sweeper than a cron.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
