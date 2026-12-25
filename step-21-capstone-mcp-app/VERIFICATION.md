# Verification: Stockroom Inventory

**Version:** set to the released commit when the step is tagged · **Environment:** staging first, then production. Neither is deployed yet

The four levels are described in [Agentic Application Verification](../docs/agentic-app-verification.md). A row says "Not run" until it has been run against the deployed server.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`, `npm run architecture`, `npm run check:secrets` | Checked on every push | [CI runs](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-21.yml) |
| 2. Automated tests | `npm test`: Worker, Postgres, cross-tenant and widget suites | Checked on every push | [CI runs](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-21.yml) |
| 3. Running app in a browser | The five acceptance tests in [CLIENT.md](CLIENT.md) on staging, as both test users | Not run: waiting for deployment | `verification/browser/` |
| 4. Business oracle | `npm run verify:oracle` as two test users | Not run: answers and deployment pending | [`verification/oracle.md`](verification/oracle.md) |

## Design calls

| Call | Proposed | Decision and reason |
| --- | --- | --- |
| Browser driver | The browser beside the coding agent. A person signs in as the test users, so no password reaches the agent, and it drives the real Claude and ChatGPT pages. Playwright would be easier to repeat, but would test the reference host instead of the two clients. | Pending |
| Oracle cases and match rule | The cases and the exact-text rule in `oracle.md` | Pending |

## What failed and what changed

Writing the oracle showed that the server sent product rows without totals, so a model would have to add up the stock value itself. `list_stock`, `inventory_overview` and the reorder screens now return a `summary` with units, incoming, shortages and value at cost, with a test that it matches the rows shown.

## What this does not prove

- Levels 1 and 2 use local Postgres and a local Workers runtime, not Neon through Hyperdrive.
- The oracle tests prove that every case reaches a figure and that a wrong answer is caught. They do not say whether the figures are right. That needs the answers worked out by hand.
- The sample data is small and synthetic, so nothing here covers real customer volumes.
