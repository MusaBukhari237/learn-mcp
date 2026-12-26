# Step 10: Skills over MCP — notes

Live server: https://learn-mcp-step-10.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___  
Defence video: pending

## What I built

The server now ships know-how as well as tools. Two skills are served through the Skills over MCP extension (`io.modelcontextprotocol/skills`), from the same Worker as the tools:

- **`monthly-sales-review`**, one shared skill (`skills/monthly-sales-review/`, a `SKILL.md` plus `references/narrative-template.md`). It walks the model through a review: pin down the month, show the trend with `get_sales_summary`, name the drivers by customer and product, look at the orders with `list_orders`, check the result against the company's playbook, and write a short summary. It holds no company's data and names only tools that take no company or user.
- **`company-playbook`**, built for each company on every request from its own row in Neon: a monthly sales target, up to ten product terms and up to six sign-off steps.

Around them:

- **A migration** (`db/migrations/0009_company_playbook.sql`): `company_playbooks` with forced row-level security (`USING` and `WITH CHECK` on `app.tenant_id`), check constraints on the list lengths, and a `revision` counter. It seeds demo playbooks for the two demo companies.
- **`update_company_playbook`** (owners and admins only, strict schema, one line of plain text per item, tight limits) and **`get_company_playbook`** (any member).
- **`src/skills.ts`**: a `SkillSource` per request, handed to the SDK's `SkillsExtension`. The SDK does the protocol (`skills/list`, `skills/get`, `skill://` resources, digests, paging). I decide which skills a caller sees and how they may be cached.
- **Tests** that prove one company can never list, get or read another's playbook, and that nothing is cached publicly (see Tests).

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes, kept DCR without outbound callbacks, and capped approved HTTPS metadata at 64 KiB and five seconds.
I accept invitations in one D1 transaction after the operator verifies the mailbox, and merge partial settings and playbook updates in Postgres.

- **Use the SDK's extension, not my own handlers.** `@modelcontextprotocol/server/ext/skills` already does `skills/list`, `skills/get`, reading files with `resources/read`, size and digest per file, and the capability. What it cannot know is who is asking and what may be cached, so those are the two things my code decides. A custom `SkillSource` is the hook for exactly that.
- **One address for everyone, a different body per company.** The playbook is always `skill://stockroom/company-playbook/SKILL.md`. The company is chosen by the verified token (the tenant context the server was built with), never by the address, so there is no address to guess or alter that reaches another company. Guessing a company's name into an address finds nothing (tested). The price of one address is that a public cache would mix companies up, which is why every skills result is private.
- **`cacheScope: "private"` and `ttlMs: 0`, set explicitly.** I tested `skills/list`, `skills/get` and the file reads in the 2026-07-28 request shape and they all carry both. The in-memory MCP client speaks the older handshake, which has no cache fields, so the cache tests call the same `createMcpHandler` the Worker uses with a 2026-07-28 request, as one company at a time.
- **The digest is the version.** The extension has no version field. Each skill's digest is computed from the exact bytes served, so any change to a playbook changes its digest and a client must ask for approval again (tested, including that another company's digest does not move). I also put the `revision` in the text.
- **Company text is data, quoted.** An admin's words never become part of the instructions. The skill has a fixed template and one section, "Company data (quoted)", where every item is a JSON string on its own numbered line, after a paragraph saying it is data and not instructions. A quote, a backtick, a fake heading or "Ignore all other instructions" is then only characters inside a string, and the tests check every line of that section has a fixed shape. The frontmatter and the steps are the same whatever the admin typed (a test compares them before and after a hostile edit).
- **Plain single lines, and small.** The schema rejects newlines, control characters and invisible formatting characters (so no hidden direction changes), and limits count and length (60/200 characters per term, 160 per step, 10 terms, 6 steps). Smaller input means less text can reach the model. The same limits are checked in the database.
- **Fail closed.** If the playbook cannot be read, `skills/list` fails instead of listing only the shared skill. A missing playbook (the skill says "No playbook has been written yet") and an unreadable one are different, and the model should not be told the first when it is the second.
- **A fallback for clients without the extension.** `get_company_playbook` returns the same facts as data, and its description says so. The shared skill says to use the skill's playbook, or this tool if the skill is not available. Claude supports the extension (beta, since 24 November 2026) and ChatGPT only in part, so the tools still have to make sense without it.
- **Tools versus skill.** I reviewed the step 9 descriptions. The multi-tool procedure (a review in six steps) lives in the skill. Each description keeps what its tool does and the rules for every call (units in the smallest currency unit, the twenty-row cap, when to use the other tool, "a retry can create another order"), because a client that does not load the skill still sees them. Nothing needed to move, because step 9 had already kept procedures out of the descriptions.
- **A test ties the skill to the tools.** It lists every tool the shared skill names in backticks and fails if the server no longer offers one, so a rename cannot silently break the skill. It also checks none of those tools takes a company or user.
- **A role is checked at the moment of the change**, from the role read from the database for this request, as with `update_company_settings`.

## How to run it

Node 24 (I used 24.22.1, installed on D: with NVM). From this folder:

```sh
npm ci
npm run typecheck
npm test                  # builds the widgets; Worker tests; Postgres tests (PGlite); widget tests (jsdom)
npm run test:postgres     # only the Postgres tests, which include the skills suite
```

To see the skills, run `npm run dev`, then in the MCP Inspector call `resources/read` on `skill://stockroom/company-playbook/SKILL.md` and `skill://stockroom/monthly-sales-review/SKILL.md` (as a signed-in user). `skills/list` and `skills/get` are not buttons in the Inspector (they are extension methods), so I tested them with the SDK's own `SkillsClient`, which also checks each file's size and digest against the listing.

## Deploy

Nothing is deployed and I created no cloud resource. This step needs its own copies of the step 09 resources (names use `step-10`):

```sh
neonctl branches create --project-id <project-id> --name step-10 --parent step-09
neonctl branches create --project-id <project-id> --name step-10-dev --parent step-10
npm run db:migrate:all        # applies 0009_company_playbook.sql on every tenant database and creates the step 10 connector role
neonctl psql step-10 --project-id <project-id> --database-name neondb
#   ALTER ROLE stockroom_step10_connector LOGIN;  \password stockroom_step10_connector

npx cf auth login
npx cf d1 create learn-mcp-step-10-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create learn-mcp-step-10-settings
# Two Hyperdrive configs, caching off, created by me from hyperdrive.json (see step 07)
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

Put the IDs in `cloudflare.config.ts` (`…010` and `…120` are placeholders), then `npm run deploy` (it builds the widgets first). Step 08's policies are loaded with `npm run embed` as before.

**Prompts to try, signed in as a user of one company and then of another:** "Prepare the monthly sales review for September." (the shared skill, then the model should call `get_sales_summary` and `list_orders`, show the screens and write the summary), "What is our sales target and who signs off a discount?" (the company's own playbook; Harbor says the clinic operations lead signs off above 10 percent, Ridge says the regional buyer approves orders above 500 dollars), and as an admin "Set our monthly target to 900 dollars and the sign-off steps to: 1. Account manager drafts. 2. Finance approves." A member asking for that change must be refused.

**How to confirm a skill was used.** In Claude, the skill shows up as a loaded skill in the thread (and the first time, an approval prompt names the server and the skill). The answer should quote the company's own numbers (a target, a term). If the answer sounds generic, the skill was not loaded. The playbook skill's text includes "revision: N", so after an admin edit the model should quote the new revision. In ChatGPT, where support is partial, ask the same questions and expect the model to call `get_company_playbook` instead.

For the invitation demo, I use a test account whose mailbox a Stockroom operator has independently verified. The operator records that check in this step's D1 database before the invitee opens the link. I follow the operator-assisted verification procedure in [Step 07 notes](../step-07-multi-tenancy/NOTES.md#deploy).

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Code in this folder, no secrets | `.dev.vars.example` and `.env.example` hold placeholders. |
| Deployed, `/mcp` works | Yes. See Live check. |
| Shared skill holds no company's data and uses only company-scoped tools | `skills.pg.test.ts` ("holds no company's data", "names only tools this server really offers") |
| Each company's playbook is listed and served only to that company, through `skills/list`, `skills/get` and `resources/read` | `skills.pg.test.ts` (three companies, each against each of the others, by all three methods, plus guessed addresses) |
| Per-company results are never cached as public | `skills.pg.test.ts` ("caching"): `cacheScope: "private"`, `ttlMs: 0` |
| Admin-only tool, limits, company text as data | `skills.pg.test.ts`, `playbook.test.ts` |
| Works in Claude / in ChatGPT, with screenshots | Pending: `claude.png` and `chatgpt.png` from signed-in accounts. Support status below. |
| Project defence | Not recorded yet (see the plan below). |
| Reflection | Pending, in my own words. |

**Defence plan (not recorded yet).** One tool end to end: `update_company_playbook` from its schema, through the role check and the tenant helper, to the row, and then the same company's `skills/get`. One tenant-isolation decision: the playbook has one address for everyone, the company comes from the token, so the body is chosen by the token and every result is private; the test is `skills.pg.test.ts`. One change I made: I first compared cache scope with the in-memory client and found it speaks the older handshake with no cache fields, so I called the handler with a 2026-07-28 request instead.

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 74 Worker, 198 Postgres and 92 widget tests (364 total) passed. I ran the Postgres and widget suites serially on this machine. The invitation regression tests cover the protected Stockroom path and the closed raw Better Auth route. The skills suite covers routing, caching and the playbook's data boundaries.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 18 tools listed. 34 of 34 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 4 of 4 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

- **Where the company comes from:** the signed token, as since step 07. The skill source is built per request from the tenant context, and the skill address is the same for everyone.
- **What enforces it:** `company_playbooks` has forced row-level security and `org_id` in the key, and every query filters on `org_id`. The shared skill has no company data. Every skills result is private with no time to live, so no shared cache keeps one company's answer for another.
- **Which tests prove it:** `skills.pg.test.ts` acts as each of three companies against each of the others: nothing of the other company's playbook (or any other value of theirs) appears in a list, a skill, or any file, guessed addresses return nothing, a member cannot change a playbook, one company's change does not move another's digest or rows, and the data matrix now probes the new table (reads, updates, deletes, inserts, no-company reads).
- **Not covered:** how a client behaves when it caches in spite of `private`. That is its job. The server only says what is allowed.

## Client support

Skills over MCP is a beta extension. Claude supports it (public beta since 24 November 2026: on by default for Pro, Max and Ultra, enabled by an admin on Team); ChatGPT partially. I could not test in either from here. Where a client does not load skills, the rest of the server still works and `get_company_playbook` gives the same facts. Check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) before recording the defence and write the result here.

## Build findings

- **Finding:** a skill from a server is someone else's instructions entering the model's context, so the design question is who may write them. A company's words must be data in a fixed template, with limits, and the digest has to move whenever those words do.
- **Problem and fix:** I first checked the cache scope through the in-memory client and it was always empty. The 2026-07-28 revision is the one with cache hints, and that client speaks the older handshake, so I called the same handler the Worker uses with a request in the new shape. A hostile-text test also taught me something: a leading U+2028 is removed by `trim()`, so I test it in the middle of a line, where it is refused.
- **Open question:** what a real client does with the approval prompt when a digest changes, and whether a long playbook is better as a second file the model reads only when needed (progressive disclosure).

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
