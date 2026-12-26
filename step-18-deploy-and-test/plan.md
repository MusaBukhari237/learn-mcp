# Production plan

**Status:** draft, waiting for approval. Staging and production are both running with synthetic data so they can be checked.

**Goal.** Run the sales assistant in staging and production so that a mistake in one cannot reach the other's data, jobs or sign-ins.

| Resource | Development | Staging | Production |
| --- | --- | --- | --- |
| Worker | local `cf dev` | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Address | localhost | workers.dev | workers.dev, or a custom domain through `STOCKROOM_PRODUCTION_DOMAIN` |
| Sign-in data | local D1 | own D1 database | own D1 database |
| Settings and cache | local KV | own KV namespace | own KV namespace |
| Business data | PGlite or a dev branch | own Neon databases, synthetic rows | own Neon databases, synthetic demo rows |
| Database access | local | two Hyperdrive configs, caching off | two Hyperdrive configs, caching off |
| Queues, Workflow, Durable Objects | local | names end in the stage | production names |
| Secrets | `.dev.vars` | own `BETTER_AUTH_SECRET` and `CONFIRMATION_SECRET` | own values, never copied from staging |

**Order of work.** Create the staging resources, migrate, deploy, run the gate in [RELEASE.md](RELEASE.md), then review with [REVIEW.md](REVIEW.md). Only then create and deploy production from the same commit. Finish with a practice rollback.

**Stop if** a cross-tenant check fails, an oracle answer differs, or any resource ID appears in both environments.

**Known costs and limits.** The free plan allows ten Hyperdrive configs per account, shared with the other steps. So the live servers use one config each: both database bindings point at the shared database. The dedicated-database route runs live in step 07 and in the Postgres tests here. A client on the enterprise tier needs the second config back.

**Approval:** pending
