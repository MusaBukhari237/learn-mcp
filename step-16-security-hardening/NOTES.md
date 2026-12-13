# Step 16 · Security hardening

**Live MCP URL** — Pending deployment. No host screenshots or live results claimed.

See SECURITY.md and THREAT-MODEL.md. The tool registry fails closed for missing access levels. A form or two-call confirmation binds the arguments, tool, user, company and expiry. A per-user Durable Object consumes the nonce. Import retries retain stable keys, and report approval checks the current role again before dispatch. Migration 0015 upgrades step 15's UUID keys in place and restores forced RLS before commit.

## Local verification

Typecheck passed. 165 Workers, 480 database and 70 widget tests passed. These include tenant isolation, stale authority, argument changes, request replay, injection, scopes and audit access.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. 

## Deployment

Provision a separate Worker, notes/settings KV, D1, fresh Neon branches for shared and dedicated data, two uncached Hyperdrive bindings, four queues and a Workflow. Set the resource IDs and the Worker origin in cloudflare.config.ts. Apply migrations locally before remote D1. Run npm run db:migrate:all with owner URLs in ignored .env. Give Hyperdrive restricted connector credentials only. Set independent BETTER_AUTH_SECRET and CONFIRMATION_SECRET values via the Cloudflare secret prompts. Test /mcp locally before npm run deploy.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Reflection prompts for the learner

- What did you learn about role and scope checks?
- How did you verify a lost approval cannot publish a report?
- What would you investigate next about single-use confirmation state?

