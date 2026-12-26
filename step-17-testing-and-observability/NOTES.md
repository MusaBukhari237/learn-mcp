# Step 17 · Testing and observability

Live server: https://learn-mcp-step-17.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

The 30 prompts in evals/cases.json separate tool choice from read-only execution. Model calls use the staging tool list and a closed allowlist for the connector. See ARCHITECTURE.md and OBSERVABILITY.md. An intentional driver import caused exit 1 with `DB01 driver outside database module src\\order-tools.ts:1`. The import was removed and the check passed.

## Local verification

Typecheck, architecture, widget build and 22 targeted audit and static tests passed. Inspect CI for the full suite.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 30 tools listed. 40 of 40 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 23 of 23 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; import asked first; queue finished: 2 saved, 1 refused; report started; Workflow waits for approval; Harbor cannot read the report; approved; report published; tool call became a task; task can be followed; Harbor cannot follow it; event types listed; the new orders were announced; destructive tool asks first, then works; the same yes cannot be used twice; audit log has the calls.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Deployment

Provision a separate Worker, notes/settings KV, D1, fresh Neon branches for shared and dedicated data, two uncached Hyperdrive bindings, four queues and a Workflow. Set the resource IDs and the Worker origin in cloudflare.config.ts. Apply migrations locally before remote D1. Run npm run db:migrate:all with owner URLs in ignored .env. Give Hyperdrive restricted connector credentials only. Set independent BETTER_AUTH_SECRET and CONFIRMATION_SECRET values via the Cloudflare secret prompts. Test /mcp locally before npm run deploy.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Verification evidence

See [VERIFICATION.md](VERIFICATION.md) and the cases in [verification/oracle.md](verification/oracle.md). The browser and oracle runs need a signed-in person and hand-worked answers.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
