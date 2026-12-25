# Verification: sales assistant release

**Version:** set to the released commit when the step is tagged · **Environment:** staging first, then production. Neither is deployed yet

The four levels are described in [Agentic Application Verification](../docs/agentic-app-verification.md). A row says "Not run" until it has been run against the deployed server.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`, `npm run architecture`, `npm run check:secrets` | Checked on every push | [CI runs](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-18.yml) |
| 2. Automated tests | `npm test`: Worker, Postgres, cross-tenant and widget suites | Checked on every push | [CI runs](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-18.yml) |
| 3. Running app in a browser | The cross-client test plan on staging, as both test users | Not run: waiting for deployment | `verification/browser/` |
| 4. Business oracle | `npm run verify:oracle` as two test users | Not run: answers and deployment pending | [`verification/oracle.md`](verification/oracle.md) |

## Design calls

| Call | Proposed | Decision and reason |
| --- | --- | --- |
| Browser driver | The browser beside the coding agent. A person signs in as the test users, so no password reaches the agent, and it drives the real Claude and ChatGPT pages. Playwright would be easier to repeat, but would test the reference host instead of the two clients. | Pending |
| Oracle cases and match rule | The cases and the exact-text rule in `oracle.md` | Pending |

## What failed and what changed

Nothing at levels 3 and 4 yet.

## What this does not prove

- Levels 1 and 2 use local Postgres and a local Workers runtime, not Neon through Hyperdrive.
- The oracle tests prove that every case reaches a figure and that a wrong answer is caught. They do not say whether the figures are right. That needs the answers worked out by hand.
- The sample data is small and synthetic, so nothing here covers real customer volumes.
