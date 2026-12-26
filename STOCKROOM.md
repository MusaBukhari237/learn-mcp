# Stockroom

**Ask your shop's stock and sales questions in chat, and approve the work from there.**

Stockroom is a set of remote MCP servers for small distributors and shops. They answer in Claude or ChatGPT with real screens, keep each company's data apart, and never order, publish or charge anything without a person saying yes.

[![Steps 01 to 16](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-01-16.yml/badge.svg)](https://github.com/MusaBukhari237/learn-mcp/actions) [![Step 18](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-18.yml/badge.svg)](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-18.yml) [![Step 20](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-20.yml/badge.svg)](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-20.yml) [![Step 21](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-21.yml/badge.svg)](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-21.yml)

![Stockroom Inventory showing two products to reorder, and the order form it prepared](previews/inventory.png)

## The problem it solves

A buyer has four packs of tea, 32 already on the way and a target of 36. A reorder list that looks only at the shelf would suggest buying twice. Stockroom Inventory counts what is coming separately from what has arrived, and leaves the decision with the manager.

| | |
|---|---|
| ![A purchase order waiting for a manager](previews/approval.png) | ![A sales dashboard with two figures, a breakdown and an honest gap](previews/dashboard.png) |
| **Nothing is ordered without a manager.** Stock moves once, when the goods arrive. | **The question decides the screen.** When there is too little data, it says so. |
| ![An orders table and an order form](previews/orders.png) | ![A sales report asking before a big job, then waiting for approval](previews/report.png) |
| **Orders inside the chat.** The server checks the company, prices and total. | **Long work waits for a person.** The report publishes only after approval. |

These are previews of the real widgets with sample data, captured in a browser. They are not Claude or ChatGPT screenshots.

## How a request is handled

```mermaid
flowchart LR
  C["Claude or ChatGPT"] -->|"/mcp with a token"| W["Worker"]
  W --> R["Durable Object<br/>answers the request"]
  R --> T{"Tenant check<br/>company, member, role"}
  T -->|refused| X["Clear error"]
  T -->|allowed| K["Tool"]
  K --> N[("Neon Postgres<br/>row-level security")]
  K --> Q["Queue and Workflow"]
  Q -->|"checks the role again"| N
  K --> S["Widget and short text"]
  A[("D1<br/>sign-in and members")] --> T
```

The company comes only from the verified token. No tool takes a company or user ID, and Postgres refuses other companies' rows even if a query forgets to filter.

## What is running

Checked on 26 December 2026. All 21 servers are live. Steps 01 to 03 need no sign-in and hold shared public notes, so use made-up text there. From step 04 a server refuses anyone without a valid token. "Reads" counts calls made as two different companies, with neither seeing the other's names from step 05 on.

| Step | What it adds | Address for an MCP client | Checks passed live |
|---|---|---|---|
| [01](step-01-hello-world/NOTES.md) | First remote server | `https://learn-mcp-step-01.stockroom-mb237.workers.dev/mcp` | Both tools |
| [02](step-02-tool-design/NOTES.md) | Notes with careful tool design | `https://learn-mcp-step-02.stockroom-mb237.workers.dev/mcp` | Create, read and list a note |
| [03](step-03-resources-and-prompts/NOTES.md) | Resources and prompts | `https://learn-mcp-step-03.stockroom-mb237.workers.dev/mcp` | Notes, prompt and resource |
| [04](step-04-auth/NOTES.md) | Sign-in, companies and roles | `https://learn-mcp-step-04.stockroom-mb237.workers.dev/mcp` | 4 reads, 4 write checks |
| [05](step-05-relational-databases/NOTES.md) | Reads from Postgres | `https://learn-mcp-step-05.stockroom-mb237.workers.dev/mcp` | 12 reads |
| [06](step-06-neon-production/NOTES.md) | Safe writes and row-level security | `https://learn-mcp-step-06.stockroom-mb237.workers.dev/mcp` | 18 reads, 4 write checks |
| [07](step-07-multi-tenancy/NOTES.md) | Many companies, shared and dedicated databases | `https://learn-mcp-step-07.stockroom-mb237.workers.dev/mcp` | 22 reads, 4 write checks |
| [08](step-08-semantic-search-pgvector/NOTES.md) | Policy search that cites or abstains | `https://learn-mcp-step-08.stockroom-mb237.workers.dev/mcp` | 30 reads, 4 write checks |
| [09](step-09-generative-ui-mcp-apps/NOTES.md) | Orders, chart and order form as widgets | `https://learn-mcp-step-09.stockroom-mb237-b.workers.dev/mcp` | 32 reads, 4 write checks |
| [10](step-10-skills-over-mcp/NOTES.md) | Shared and per-company skills | `https://learn-mcp-step-10.stockroom-mb237-b.workers.dev/mcp` | 34 reads, 4 write checks |
| [11](step-11-durable-objects/NOTES.md) | Draft orders and rate limits | `https://learn-mcp-step-11.stockroom-mb237-b.workers.dev/mcp` | 36 reads, 7 write checks |
| [12](step-12-queues/NOTES.md) | Bulk import in the background | `https://learn-mcp-step-12.stockroom-mb237-b.workers.dev/mcp` | 36 reads, 9 write checks |
| [13](step-13-cloudflare-workflows/NOTES.md) | Report that waits for approval | `https://learn-mcp-step-13.stockroom-mb237-b.workers.dev/mcp` | 36 reads, 14 write checks |
| [14](step-14-tasks/NOTES.md) | The report as a Task | `https://learn-mcp-step-14.stockroom-mb237-b.workers.dev/mcp` | 36 reads, 17 write checks |
| [15](step-15-events/NOTES.md) | Order events | `https://learn-mcp-step-15.stockroom-mb237.workers.dev/mcp` | 38 reads, 19 write checks |
| [16](step-16-security-hardening/NOTES.md) | Confirmations, scopes and audit log | `https://learn-mcp-step-16.stockroom-mb237.workers.dev/mcp` | 40 reads, 23 write checks |
| [17](step-17-testing-and-observability/NOTES.md) | Architecture check and evaluation cases | `https://learn-mcp-step-17.stockroom-mb237-b.workers.dev/mcp` | 40 reads, 23 write checks |
| [18](step-18-deploy-and-test/NOTES.md) | Staging, production and rollback | `https://learn-mcp-step-18.stockroom-mb237-b.workers.dev/mcp` | 40 reads, 23 write checks |
| [19](step-19-generative-ui-dashboard/NOTES.md) | Dashboard chosen by the question | `https://learn-mcp-step-19.stockroom-mb237-b.workers.dev/mcp` | 40 reads, 23 write checks |
| [20](step-20-billing-and-distribution/NOTES.md) | Plans, limits and sandbox billing | `https://learn-mcp-step-20.stockroom-mb237-b.workers.dev/mcp` | 42 reads, 32 write checks |
| [21](step-21-capstone-mcp-app/NOTES.md) | **Stockroom Inventory**, the capstone | `https://learn-mcp-step-21.stockroom-mb237.workers.dev/mcp` | 16 reads, 9 write checks |

Repeat the public part yourself with `node verify-public.mjs` from the root. It needs no account. It checks the three open servers, and that the other 18 refuse a missing or forged token and publish matching sign-in details.

**What it costs.** Everything runs on free plans, which shaped three choices:

- Sign-in needs more than the 10 ms of CPU a free Worker gets, so requests are answered inside a Durable Object, which has a larger allowance.
- An account may have ten D1 databases and ten Hyperdrive configs, so the steps are split over two accounts. Steps 08 to 20 point both database bindings at the shared database. The dedicated database for a larger customer runs live in step 07 and in the tests of every later step.
- Scheduled event delivery runs every six hours instead of every minute. New orders still announce themselves at once.

**Still to do.** Screenshots and tool-choice evaluations in Claude and ChatGPT, the hand-worked business answers, a real buyer's verdict and the recorded defences. Each step's notes say what is missing. Passing tests and live calls do not replace those.

**Verification.** Steps [17](step-17-testing-and-observability/VERIFICATION.md), [18](step-18-deploy-and-test/VERIFICATION.md) and [21](step-21-capstone-mcp-app/VERIFICATION.md) each say what has run at four levels and what has not.

## Try the inventory demo offline

Use a fresh clone with Node 24.22.1. Run these commands from the capstone folder.

```sh
npm ci
npm run typecheck
npm run architecture
npm run check:secrets
npm test
```

Open `widgets/dist/gallery.html`. Choose **Prepare reorder** and review 32 TEA and 18 RICE for PKR 53,260. Choose **Request approval** and check the overview. Fifty units are incoming, with 36 still on hand. Review the order, simulate approval and then simulate receipt. On hand becomes 86. Reset restores the opening quantities. The simulation has no access to real inventory.

## Review paths

| Question | Where to look |
|---|---|
| How does a company get selected? | [OAuth](step-04-auth/NOTES.md), [routing](step-07-multi-tenancy/NOTES.md), [transaction boundaries](step-21-capstone-mcp-app/src/db.ts) |
| What happens if permission changes during a job? | [Queues](step-12-queues/NOTES.md), [approval](step-13-cloudflare-workflows/NOTES.md), [hardening](step-16-security-hardening/NOTES.md) |
| How do tool choices become screens? | [Dashboard](step-19-generative-ui-dashboard/NOTES.md), [inventory widget](step-21-capstone-mcp-app/widgets/src/inventory.tsx), [30 inventory scenarios](step-21-capstone-mcp-app/evals/manual.md) |
| How are duplicate webhooks and receipts handled? | [Sandbox billing](step-20-billing-and-distribution/src/billing.ts), [order transitions](step-21-capstone-mcp-app/src/inventory.ts), [database constraints](step-21-capstone-mcp-app/db/migrations/) |
| Which checks run on every push? | [All workflows](https://github.com/MusaBukhari237/learn-mcp/actions) |
| What did going live break? | [Checkout](step-20-billing-and-distribution/NOTES.md), [CPU limit](step-09-generative-ui-mcp-apps/NOTES.md), [rollback rehearsal](step-18-deploy-and-test/RELEASE.md) |

For deployment use step-specific environment variables instead of editing tracked binding IDs. In Steps 02–17 the prefix is `STOCKROOM_STEP_NN_` with the two-digit step number. From 18 use `STOCKROOM_STAGING_` or `STOCKROOM_PRODUCTION_` within that step’s environment. Supply the applicable `SUBDOMAIN`, `KV_ID`, `D1_ID`, `SHARED_ID` and `DEDICATED_ID` values from that step’s own resources. Keep actual credentials in the Worker secret store. The only early direct database URL secret belongs to Step 05.

## Notes for anyone running the work-checker

Two of its exceptions appear in most steps from 04 on. Both were read by hand.

- **"A migration grants BYPASSRLS".** No role gets it. The connector is created with `NOBYPASSRLS`. The text match comes from `rolbypassrls` in [`db/connector.sql`](step-07-multi-tenancy/db/connector.sql), where the script stops if the connector role ever holds that right.
- **"A schema has an ID field that may let the caller choose the company or user".** The fields are in `src/tenant.ts`, which checks the verified token and the job envelope, and in `src/audit.ts`, which describes an output row. No tool takes them as input, and the cross-tenant tests send them to confirm they are refused.
