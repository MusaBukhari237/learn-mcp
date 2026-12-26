# Step 11: Per-user state with Durable Objects — notes

Live server: https://learn-mcp-step-11.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

## What I built

The server now keeps small, exact, per-user state in a Cloudflare Durable Object, inside the same Worker that serves `/mcp`.

- **`UserState`**, one Durable Object per signed-in user, on SQLite-backed storage (`exports.durableObject({ storage: "sqlite" })` in `cloudflare.config.ts`). It holds two things: a **draft order** and a **write-call counter**.
- **Four draft tools.** `add_to_draft` builds the order over several messages (customer, date, product lines, combined when the same product is added again), `view_draft` shows it with names, current prices, the total and what is still missing, `clear_draft` throws it away, and `submit_draft` saves it to Neon.
- **A write limit of 20 calls a minute per user**, for every tool that changes something. A refused call says what happened, how many seconds to wait, and that retrying sooner will be refused again. Nothing is changed by a refused call.
- **An alarm** that clears a draft nobody touched for 24 hours.
- Everything from steps 1 to 10 still works: widgets, skills, search, tenant router.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes, kept DCR without outbound callbacks, and capped approved HTTPS metadata at 64 KiB and five seconds.
I accept invitations in one D1 transaction after the operator verifies the mailbox, and merge partial settings and playbook updates in Postgres.

- **The object is named only by the tenant helper.** `userStateFor(namespace, ctx)` calls `tenantObjectName(ctx)`, which gives `org:<orgId>:user:<userId>` from the verified token. No draft tool takes a user or a company (strict schemas, and the "no tool accepts a company or user ID" test now lists them). The same user ID in two companies therefore reaches two different objects.
- **No McpAgent.** `/mcp` stays the stateless `createMcpHandler`. The object holds application state behind the verified user, not an MCP session. Nothing is kept in a class field: an idle object is evicted from memory, so every value is read from, and written to, storage.
- **`ctx.storage.kv`, the synchronous API, and a core with no `await`.** The rules (`src/user-state-core.ts`) are plain code over a tiny sync key-value interface. With no `await` between reading the count and writing it, no other call can interleave, so the limit is exact even for truly simultaneous calls. The same core runs in the object and in the Node tests, so the rules tested are the rules deployed.
- **Sliding window, not a fixed minute.** A call is allowed when fewer than 20 calls happened in the last 60 seconds. A fixed window lets 40 calls through across a boundary. The refusal says how long until the oldest counted call leaves the window.
- **The limit is one wrapper, applied to every write tool.** `limitWriteTools` wraps `server.registerTool` once, before any tool is registered, and counts any tool annotated `readOnlyHint: false`. A later step's write tool is limited with no extra work, and reads are never counted. A test lists every write tool the server offers and checks each one is refused once the limit is used up.
- **Submitting is safe to repeat.** The draft has its own ID and that ID becomes the order's ID (`createOrderOnce`, with `ON CONFLICT (org_id, order_id) DO NOTHING`). If the order was saved but the reply was lost, the retry finds the existing order, returns it with `alreadySaved: true` and clears the draft. The draft is cleared only after the order is saved. `beginSubmit` freezes the draft during an uncertain submit, so an edit cannot change an order that may already exist.
- **Unknown customers and products are refused while the draft is built**, not at the end, with the IDs named in the error. A product from another company is "unknown" in the same way, because the lookup runs through the tenant router with row-level security.
- **KV or Neon for drafts?** I rejected both. KV can be a little stale, which is the wrong guarantee for a counter, and Neon would add a table, locking and database load for something that lives for minutes. Orders stay in Neon: they are business records, read across users under row-level security.
- **Cloudflare's rate-limiting binding?** Rejected for this: its counts are approximate and kept per location, so it cannot give an exact per-user limit.
- **Reaching the object through `ctx.exports`.** The class lives in this Worker, so the code uses `exports.UserState` from `cloudflare:workers`. The `exports` entry in the config is what creates the namespace. There is no separate binding to name or to keep in step.

## How to run it

Node 24 (I used 24.22.1, installed on D: with NVM). From this folder:

```sh
npm ci
npm run typecheck
npm test                  # builds the widgets; Worker-runtime tests (real Durable Object); Postgres tests (PGlite); widget tests (jsdom)
npm run test:postgres     # only the Postgres suites, which include the draft tools and the write limit
npx vitest run test/user-state.test.ts   # only the real Durable Object tests, in the Workers runtime
```

To try it, `npm run dev`, connect the MCP Inspector to `http://localhost:8787/mcp`, and call `add_to_draft`, `view_draft` and `submit_draft` as a signed-in user. Calling `clear_draft` 21 times in a minute shows the limit.

## Deploy

Nothing is deployed and I created no cloud resource. This step needs its own copies of the step 10 resources (names use `step-11`). The Durable Object needs nothing created by hand: deploying the `exports` entry creates its namespace.

```sh
neonctl branches create --project-id <project-id> --name step-11 --parent step-10
neonctl branches create --project-id <project-id> --name step-11-dev --parent step-11
npm run db:migrate:all        # creates the step 11 connector role (no new migration in this step)
neonctl psql step-11 --project-id <project-id> --database-name neondb
#   ALTER ROLE stockroom_step11_connector LOGIN;  \password stockroom_step11_connector

npx cf auth login
npx cf d1 create learn-mcp-step-11-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create learn-mcp-step-11-settings
# Two Hyperdrive configs, caching off, created by me from hyperdrive.json (see step 07)
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

Put the IDs in `cloudflare.config.ts` (`…011` and `…120` are placeholders), then `npm run deploy` and `npx cf durable-objects namespaces list` to see `UserState`.

**Prompts to try, in Claude and ChatGPT:** "Start an order for Harbor Clinics: two cold-chain carriers." Then, in later messages, "Add a roll of packing tape", "Show me the draft", "Make the date 1 December", "Submit it". To see the limit: "Clear my draft 25 times, one call at a time" (some clients run parallel calls one after another while the limit refills, so ask for enough calls to pass it at that pace). The error should tell the model how long to wait.

For the invitation demo, I use a test account whose mailbox a Stockroom operator has independently verified. The operator records that check in this step's D1 database before the invitee opens the link. I follow the operator-assisted verification procedure in [Step 07 notes](../step-07-multi-tenancy/NOTES.md#deploy).

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Code in this folder, no secrets | `.dev.vars.example` and `.env.example` hold placeholders. |
| Deployed, `/mcp` works | Yes. See Live check. |
| Every Durable Object is named `org:<orgId>:user:<userId>` from the company and user, never tool input | `src/user-state-client.ts`, `drafts.pg.test.ts` ("named from the verified company and user"), the "no tool accepts a company or user ID" test in `cross-tenant.pg.test.ts` (now lists the four draft tools) |
| Cross-tenant suite still passes | `npm test`: the whole step 7 to 10 suites run unchanged |
| A cannot reach B's draft | `drafts.pg.test.ts` ("one user's draft is never reachable by another"), `user-state.test.ts` (real object) |
| Per-user rate limit, exact under simultaneous calls | `user-state.test.ts` (30 simultaneous calls on the real object: exactly 20 allowed), `drafts.pg.test.ts` ("lets exactly 20 of 30 simultaneous calls through") |
| Alarm clears idle drafts | `user-state.test.ts` runs the real alarm (`runDurableObjectAlarm`) |
| Works in Claude / in ChatGPT, with screenshots | Pending: `claude.png` and `chatgpt.png` from signed-in accounts. |
| Reflection | Pending, in my own words. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 81 Worker, 218 Postgres and 92 widget tests (391 total) passed. New in this step: `test/tenancy/drafts.pg.test.ts` (16), `test/user-state.test.ts` (7, on the real Durable Object), and the four draft tools in the "no tool accepts a company or user ID" list.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 22 tools listed. 36 of 36 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 7 of 7 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

- **Where the company and user come from:** the signed token and the membership table, as since step 7. The object's name is built from them by one helper.
- **What enforces it:** the name (no tool input reaches it) and, for the order itself, the tenant router: a draft is saved only through `withCompany`, so forced row-level security applies, and a customer or product from another company is "unknown".
- **Which tests prove it:** a colleague, the same user ID in another shared-tier company, and the same user ID in the dedicated-tier company each see no draft of the drafter's, cannot submit or clear it, and a draft built in one company cannot save an order in another. The write limit is counted per user: one noisy person does not slow a colleague or the same ID elsewhere.
- **Not covered:** a client that caches the contents of `view_draft` is the client's job.

## Client support

Durable Objects are server-side, so every client that can call tools works the same. Some clients run "parallel" calls one after another, so the limit may refill while they run; the unit tests use truly simultaneous calls instead. I could not test in Claude or ChatGPT from here.

## Build findings

- **Finding:** a limit that must be exact needs one place that takes calls one at a time. A Durable Object gives that, and keeping its logic in a function with no `await` made the guarantee easy to see and to test.
- **Problem and fix:** a retry after a lost reply. Saving the order and clearing the draft are two systems, so one can succeed without the other. Using the draft's ID as the order ID made the retry find the order that already exists instead of creating a second.
- **Open question:** how the object behaves under heavy load in one hot company (many users, one object per user is fine, but a company-wide object would queue), and when to use the object's own SQL tables instead of the key-value API.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
