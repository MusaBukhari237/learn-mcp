# Step 18 · Environment isolation

Live server: https://learn-mcp-step-18.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___  
Defence video: pending

The mode changes the Worker, queue, Workflow and authentication names together. D1, KV, domain and Hyperdrive IDs come from the corresponding environment. The suffix also travels into queue routing so a staging delivery cannot be accepted by production. Separate Workers own separate Durable Object namespaces. No live rollout or rollback rehearsal has taken place.

## Local verification

Typecheck and eight queue tests passed. The CLI type generator can omit mode, so the default is development. The staging smoke test requires a real challenge and two different company markers.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 30 tools listed. 40 of 40 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 23 of 23 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; import asked first; queue finished: 2 saved, 1 refused; report started; Workflow waits for approval; Harbor cannot read the report; approved; report published; tool call became a task; task can be followed; Harbor cannot follow it; event types listed; the new orders were announced; destructive tool asks first, then works; the same yes cannot be used twice; audit log has the calls.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Deployment

Staging: https://learn-mcp-step-18-staging.stockroom-mb237.workers.dev/mcp. It has its own D1, KV, Neon branch, queues and secrets, and passed the same reads and isolation checks (40 of 40).

**Rollback.** Rehearsed on staging on 26 December 2026: `cf workers deployments create` moved traffic from version 2 to version 1 in 2.7 seconds, all 40 read and isolation checks passed on it, and the same command moved it forward again. No migration was involved.

See plan.md for the environments, RELEASE.md for the release gates and rollback, REVIEW.md for the review rules and VERIFICATION.md for the evidence.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
