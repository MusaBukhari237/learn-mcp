# Stockroom · implementation and evidence

A buyer has four packs of tea, 32 already on the way and a target of 36. A reorder list that looks only at the shelf would suggest buying twice. Stockroom Inventory counts incoming quantities separately from goods received. It keeps approval with the manager.

[Inventory implementation](step-21-capstone-mcp-app/src/server.ts) · [Isolation tests](step-21-capstone-mcp-app/test/tenancy/) · [Pilot offer](step-21-capstone-mcp-app/CLIENT.md) · [GitHub checks](https://github.com/MusaBukhari237/learn-mcp/actions)

## What is running

As checked on 13 December 2026, Steps 01–03 are public Workers. The authenticated Workers await deployment. Each link below is a Streamable HTTP endpoint for an MCP client. Use no authentication for these three. Steps 02 and 03 use independent public note stores. Use synthetic examples only.

| Step | Endpoint | Remote check |
|---|---|---|
| [01](step-01-hello-world/NOTES.md) | https://learn-mcp-step-01.stockroom-mb237.workers.dev/mcp | Listed both tools and greeted Lahore |
| [02](step-02-tool-design/NOTES.md) | https://learn-mcp-step-02.stockroom-mb237.workers.dev/mcp | Created a sample note, read by ID and found it by tag |
| [03](step-03-resources-and-prompts/NOTES.md) | https://learn-mcp-step-03.stockroom-mb237.workers.dev/mcp | Verified the same operations, listed prompts and read the matching resource |

Run `node verify-public.mjs` from the fork root to repeat the read-only checks against all three Workers. No credentials or dependencies are needed.

**Neon.** Steps 05–12 and 13–20 each have eight branches in separate free projects. The 05 branch has its read-only connector. Step 06 adds forced row security. From 07, the Worker targets are separate databases called `stockroom_shared` and `stockroom_dedicated_1` on each branch. The checks ran as each step’s restricted role, with login disabled. From 06 an unset tenant saw zero orders. From 07 each database returned 24 orders for its own sample company and zero for the other. Step 21 uses a fresh project and seven RLS-protected tables. [Neon inventory results](step-21-capstone-mcp-app/NOTES.md).

**Verification.** Steps [17](step-17-testing-and-observability/VERIFICATION.md), [18](step-18-deploy-and-test/VERIFICATION.md) and [21](step-21-capstone-mcp-app/VERIFICATION.md) each have a four-level evidence file that says what has run and what has not.

**Still to verify.** Connecting the authenticated Workers to these databases, live OAuth, host screenshots, model evaluations, Stripe sandbox checkout, client acceptance and personal defences are separate milestones. Published code and automated tests alone do not establish a completed step.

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

[Local inventory preview](step-21-capstone-mcp-app/local-inv.png) · [Local order form](step-21-capstone-mcp-app/local-form.png) · [Local sales dashboard](step-19-generative-ui-dashboard/local-dash.png) · [Local sales chart](step-19-generative-ui-dashboard/local-sales.png)

## Review paths

| Question | Where to look |
|---|---|
| How does a company get selected? | [OAuth](step-04-auth/NOTES.md), [routing](step-07-multi-tenancy/NOTES.md), [transaction boundaries](step-21-capstone-mcp-app/src/db.ts) |
| What happens if permission changes during a job? | [Queues](step-12-queues/NOTES.md), [approval](step-13-cloudflare-workflows/NOTES.md), [hardening](step-16-security-hardening/NOTES.md) |
| How do tool choices become screens? | [Dashboard](step-19-generative-ui-dashboard/NOTES.md), [inventory widget](step-21-capstone-mcp-app/widgets/src/inventory.tsx), [30 inventory scenarios](step-21-capstone-mcp-app/evals/manual.md) |
| How are duplicate webhooks and receipts handled? | [Sandbox billing](step-20-billing-and-distribution/src/billing.ts), [order transitions](step-21-capstone-mcp-app/src/inventory.ts), [database constraints](step-21-capstone-mcp-app/db/migrations/) |
| Which checks ran independently? | [17](https://github.com/MusaBukhari237/learn-mcp/actions/runs/49097424908), [18](https://github.com/MusaBukhari237/learn-mcp/actions/runs/49075427733), [19](https://github.com/MusaBukhari237/learn-mcp/actions/runs/49075427658), [20](https://github.com/MusaBukhari237/learn-mcp/actions/runs/49097424993), [21](https://github.com/MusaBukhari237/learn-mcp/actions/runs/49097729795) |

For deployment use step-specific environment variables instead of editing tracked binding IDs. In Steps 02–17 the prefix is `STOCKROOM_STEP_NN_` with the two-digit step number. From 18 use `STOCKROOM_STAGING_` or `STOCKROOM_PRODUCTION_` within that step’s environment. Supply the applicable `SUBDOMAIN`, `KV_ID`, `D1_ID`, `SHARED_ID` and `DEDICATED_ID` values from that step’s own resources. Keep actual credentials in the Worker secret store. The only early direct database URL secret belongs to Step 05.

## Notes for anyone running the work-checker

Two of its exceptions appear in most steps from 04 on. Both were read by hand.

- **"A migration grants BYPASSRLS".** No role gets it. The connector is created with `NOBYPASSRLS`. The text match comes from `rolbypassrls` in [`db/connector.sql`](step-07-multi-tenancy/db/connector.sql), where the script stops if the connector role ever holds that right.
- **"A schema has an ID field that may let the caller choose the company or user".** The fields are in `src/tenant.ts`, which checks the verified token and the job envelope, and in `src/audit.ts`, which describes an output row. No tool takes them as input, and the cross-tenant tests send them to confirm they are refused.
