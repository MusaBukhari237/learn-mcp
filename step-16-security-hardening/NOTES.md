# Step 16 · Security hardening

Live server: https://learn-mcp-step-16.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

See SECURITY.md and THREAT-MODEL.md. The tool registry fails closed for missing access levels. A form or two-call confirmation binds the arguments, tool, user, company and expiry. A per-user Durable Object consumes the nonce. Import retries retain stable keys, and report approval checks the current role again before dispatch. Migration 0015 upgrades step 15's UUID keys in place and restores forced RLS before commit.

## Local verification

Typecheck passed. 165 Workers, 480 database and 70 widget tests passed. These include tenant isolation, stale authority, argument changes, request replay, injection, scopes and audit access.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. 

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

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
