# Step 19 · Monthly sales dashboard

Live server: https://learn-mcp-step-19.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

Ask for a single calendar month to combine KPIs, daily revenue and leading accounts. The signed-in tenant constrains one grouped query joining products sold to orders and customers. Amounts stay in minor units. Empty periods and a missing comparison have separate states. The table, single chart and order form remain available for narrower intents. A fixed form is better for exact quantities. A generated dashboard is useful when a manager asks a broad question. See INTENTS.md. The [dashboard preview](../previews/dashboard.png) shows the real widget with sample data.

## Local verification

Architecture and typecheck passed. All 36 widget integration checks passed and the dashboard test passed after correcting the SQL join and the expected February amount to 2 × 4,200. It checks two shared companies, a dedicated company and caller-supplied identity.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 31 tools listed. 40 of 40 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 23 of 23 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; import asked first; queue finished: 2 saved, 1 refused; report started; Workflow waits for approval; Harbor cannot read the report; approved; report published; tool call became a task; task can be followed; Harbor cannot follow it; event types listed; the new orders were announced; destructive tool asks first, then works; the same yes cannot be used twice; audit log has the calls.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Deployment

See RELEASE.md for the isolated staging and production resources, release gates and rollback.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
