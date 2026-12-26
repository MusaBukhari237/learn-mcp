# Verification: sales assistant

**Version:** set to the released commit when the step is tagged · **Environment:** `learn-mcp-step-17`, live

The four levels are described in [Agentic Application Verification](../docs/agentic-app-verification.md). A row says "Not run" until it has been run against the deployed server.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`, `npm run architecture`, `npm run check:secrets` | Checked on every push | [CI runs](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-17.yml) |
| 2. Automated tests | `npm test`: Worker, Postgres, cross-tenant and widget suites | Checked on every push | [CI runs](https://github.com/MusaBukhari237/learn-mcp/actions/workflows/stockroom-17.yml) |
| 3. Running app in a browser | The orders table, sales chart and order form, as both test users | Not run yet: needs a person signed in to Claude and ChatGPT | `verification/browser/` |
| 4. Business oracle | `npm run verify:oracle` as two test users | Not run yet: the answers have to be worked out by hand first | [`verification/oracle.md`](verification/oracle.md) |

The deployed server was also called directly as both test companies, see Live check in [NOTES.md](NOTES.md). That covers sign-in, reads, writes and isolation, but not a model choosing tools or a client drawing the widgets.

## Design calls

| Call | Proposed | Decision and reason |
| --- | --- | --- |
| Browser driver | The browser beside the coding agent. A person signs in as the test users, so no password reaches the agent, and it drives the real Claude and ChatGPT pages. Playwright would be easier to repeat, but would test the reference host instead of the two clients. | Pending |
| Oracle cases and match rule | The cases and the exact-text rule in `oracle.md` | Pending |

## What failed and what changed

Nothing at levels 3 and 4 yet. The first live run failed for reasons the tests could not show: sign-in went over the free plan's CPU limit, and the sample products had no descriptions, so search by description found nothing. Requests now run in a Durable Object, and the seed copies descriptions and is tested for it. At level 1, a deliberate database driver import was refused by the architecture check. The output is in [NOTES.md](NOTES.md).

## What this does not prove

- Levels 1 and 2 use local Postgres and a local Workers runtime. Neon through Hyperdrive is covered only by the live check.
- The oracle tests prove that every case reaches a figure and that a wrong answer is caught. They do not say whether the figures are right. That needs the answers worked out by hand.
- The sample data is small and synthetic, so nothing here covers real customer volumes.
