# Step 19 · Monthly sales dashboard

**Live MCP URL** — Pending deployment. No host screenshots or live results claimed.

Ask for a single calendar month to combine KPIs, daily revenue and leading accounts. The signed-in tenant constrains one grouped query joining products sold to orders and customers. Amounts stay in minor units. Empty periods and a missing comparison have separate states. The table, single chart and order form remain available for narrower intents. A fixed form is better for exact quantities. A generated dashboard is useful when a manager asks a broad question. See INTENTS.md. local-sales.png and local-dash.png show only the sample gallery.

## Local verification

Architecture and typecheck passed. All 36 widget integration checks passed and the dashboard test passed after correcting the SQL join and the expected February amount to 2 × 4,200. It checks two shared companies, a dedicated company and caller-supplied identity.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Deployment

See RELEASE.md for the isolated staging and production resources, release gates and rollback.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Reflection prompts for the learner

- What did you learn about grouping sales by intent?
- How did you verify the ranking only includes the connected company?
- What would you investigate next about month-to-date comparisons?

