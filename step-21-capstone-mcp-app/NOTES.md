# Step 21 · Stockroom Inventory

Live server: https://learn-mcp-step-21.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___  
Defence video: pending  
Demo video: pending

A buyer can ask what is low, check incoming stock, draft replenishment for one supplier, request approval and record a full delivery. A manager sees what was approved. No tool contacts a supplier. Only inventory, membership and audit operations are registered.

[Inventory preview](../previews/inventory.png) · [Approval preview](../previews/approval.png) · [Pilot proposal](CLIENT.md) · [Risk register](SECURITY.md). The pictures are previews of the real widget with sample data. Host evidence, customer feedback, personal reflection, required reading and video links are pending.

## Design

```mermaid
flowchart LR
 Host[Claude or ChatGPT] -->|MCP over HTTPS| Worker[Inventory Worker]
 Worker -->|OAuth and membership| Auth[(D1)]
 Worker -->|User draft, nonce, limit| State[Durable Object]
 Worker -->|Company currency| KV[Workers KV]
 Worker -->|Scoped transaction via Hyperdrive| SQL[(Neon with forced RLS)]
 Worker -->|Validated result and React view| Host
```

On hand is the movement sum. Incoming is the open quantity on pending and approved orders. A product needs an order when their sum is strictly below its reorder point. The suggested quantity fills to target. Prices are stored in hundredths of PKR. Each line keeps its price at creation. A locked order row and unique movement key prevent double receipts. Staff can request purchases. Owners and admins confirm approval, cancellation or full receipt. No partial deliveries or automatic POS sync in this pilot.

**Extras chosen** — A buyer can consult catalog and terms resources and a weekly-stock-check prompt, with list_stock and list_suppliers as plain-tool fallbacks. These add database reads. A per-user Durable Object preserves drafts for 24 hours and enforces limits and nonce reuse across conversations. This adds storage and request costs. KV caches the tenant's currency for five minutes, so dashboard reads need fewer SQL round trips. All three are intended to fit a low-volume free pilot.

**Deferred** — SSO and dedicated databases need a customer requirement. Semantic search is unnecessary for exact SKU and supplier lookups. A skill would repeat the short review prompt. Queues, Workflows, Tasks and Events add operational cost without a batch or asynchronous delivery integration. The pilot is invoiced manually, so self-service billing and directory distribution can wait.

## Proposed offer and reading response to review

For an independent retailer with digital stock counts, the first service would be a weekly replenishment review. The buyer receives a checked list of shortages and draft orders grouped by supplier, ready for sign-off. Charge USD 12.25 per delivered review, four for USD 49 per store per month, plus USD 150 setup. This prices a checkable result. The pilot assumes USD 0 incremental Cloudflare and Neon spend within free quotas, reserves USD 9 per month for future hosting and USD 24 for review time, leaving USD 16 before support and overhead. These are planning assumptions. Validate with usage logs and the buyer.

## Setup and three-minute demo plan

1. Provision two isolated environments. Apply auth migrations to local D1 first, then the appropriate remote D1. Use a new Neon project and npm run db:migrate with STOCKROOM_OWNER_URL in ignored .env. Assign login credentials privately to the restricted stockroom_step21_connector role. Disable Hyperdrive query caching. Do not give the Worker owner access.
2. Connect twice with distinct synthetic users. From the two D1 memberships set DEMO_A and DEMO_B in ignored .env, then run npm run db:seed. This seeds distinct supplier names and the same known opening quantities. Use separate identities in staging and production.
3. In the first 35 seconds ask for inventory_overview. Point out 36 units, two shortages and PKR 23,330 at cost. Compare the reorder trigger with salt, which sits exactly on it.
4. By 1:20 open the reorder form. Draft 32 TEA and 18 RICE for NORTH. Request approval. Explain why a second buyer sees incoming stock.
5. By 2:20 switch to a manager. Review the ID, explicitly approve, then confirm receipt only after checking the goods. Verify 86 units and zero shortages. Retry the receipt and show the unchanged total.
6. Use the final 40 seconds to look up that ID as the other company, show the refusal and describe the commercial pilot.

## Local verification

Typecheck, architecture and local Cloudflare staging build passed. 14 Workers tests, 22 Postgres/contract checks and 4 React tests passed locally. The 30 cases in evals/cases.json are specific to inventory. The authenticated tools/list test checks the expected tools, argument names and widget URIs for all 30 cases. It does not grade model choices. For an offline rehearsal open `widgets/dist/gallery.html` after a widget build. Choose Prepare reorder → Request approval → Simulate approval → Simulate receipt. Reset starts over. This simulation only changes sample data in the browser and is excluded from the deployed app.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 16 tools listed. 16 of 16 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 9 of 9 checks passed in a separate test company: reorder draft saved; purchase order recorded; a retry does not create a second one; Harbor cannot approve it; approval asks first, then works; incoming went up, shelf did not; goods received; shelf went up by 5; receiving twice is refused.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Neon verification · 13 December 2026

Applied the migrations to a new Neon project on its own step-21 branch. All seven business tables enforce and force RLS. In a rolled-back SQL smoke test under the restricted connector role, two synthetic companies started at 36 units each. The first had two shortages and a PKR 53,260 replenishment. Repeating the movement insert left its count at 86. The second could not read the order and stayed at 36. This checked database constraints and visibility. The Worker and OAuth flow were checked later, in Live check.

## Deployment

Staging: https://learn-mcp-step-21-staging.stockroom-mb237.workers.dev/mcp. It has its own D1, KV, Neon branch and secrets, and passed the same reads and isolation checks (16 of 16).

See RELEASE.md for the isolated staging and production resources, release gates and rollback.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Verification evidence

See [VERIFICATION.md](VERIFICATION.md) and the cases in [verification/oracle.md](verification/oracle.md). The browser and oracle runs need a signed-in person and hand-worked answers.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
