# Step 04: Adding Authentication — notes

Live server: https://learn-mcp-step-04.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___  
Defence video: pending

## What I built

I added Better Auth sign-in, company selection and consent to the notes
Worker. The first account sign-up creates a personal company and makes
that user its owner. D1 holds auth and membership records. KV still holds
notes. Owners and admins can use `list_company_members`; members get
a recoverable forbidden tool result.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes and closed the raw company and invitation APIs. I kept DCR for older clients and limited outbound metadata to the approved HTTPS endpoints, 64 KiB and five seconds.

`mcp()` supplies OAuth, PKCE and discovery. `jwt()` supplies the signing
keys. I disabled the session JWT endpoint and response header so MCP only
uses OAuth access tokens. I enable authorization-code and refresh grants,
require `mcp:notes` on MCP, and set access tokens to ten minutes.

The canonical `BETTER_AUTH_URL` is the issuer. The resource is that exact
origin plus `/mcp`. This gives both hosts the same issuer, authorization and
token URLs. Better Auth validates the token signature, issuer, audience,
expiry and scope before the Worker looks up membership.

I kept company selection in D1 under the browser session, client ID and
PKCE challenge. A second connector flow in the same browser can't overwrite
the first flow's company. The selection expires after ten minutes. An
authorization grant binds that company, and refreshing keeps the grant's
company. The personal-company trigger creates the company and owner in the
same database write as the new account.

I trust the Worker origin for browser auth and use a D1-backed rate limit.
For CIMD I allow the documented Claude and ChatGPT metadata and signing-key
endpoints. Workers fetch with redirects disabled, while the client metadata
plugin can still revalidate a cached document with HTTP 304. DCR remains
available for clients that need it. Better Auth checks the callback against
the registered redirect URI before issuing a code.

## How to run it

I used Node 24.22.1, installed on D: with NVM because the installed Node
22.14 was below the Cloudflare CLI's supported range.

```sh
npm ci
npm run typecheck
npm test
npx cf d1 migrations apply 00000000-0000-4000-8000-000000000004 --dir ./migrations --local
```

Copy `.dev.vars.example` to `.dev.vars` and set `BETTER_AUTH_SECRET` to a
random value from `openssl rand -base64 32`. Then run `npm run dev` and
use `http://localhost:8787/mcp` in the MCP Inspector with Streamable HTTP.
For another port, set `STOCKROOM_DEV_ORIGIN` to the matching loopback
origin before starting the Worker. For example, in Git Bash:

```sh
STOCKROOM_DEV_ORIGIN=http://localhost:8814 npm run dev -- --port 8814
```

The suite applies the same committed SQL to local D1. `npm run
schema:generate` regenerates the Better Auth tables from `auth.schema.ts`.
The two later migrations install the signup trigger and flow selection table.

## Deploy

This step needs Worker `learn-mcp-step-04`, KV
`learn-mcp-step-04-notes`, and D1 `learn-mcp-step-04-auth`.

```sh
npx cf auth login
npx cf kv namespaces create learn-mcp-step-04-notes
npx cf d1 create learn-mcp-step-04-auth
```

Put the returned KV and D1 IDs in `cloudflare.config.ts`. Set the production
`BETTER_AUTH_URL` to the public Worker origin, for example
`https://learn-mcp-step-04.<your-workers-subdomain>.workers.dev`.
Then apply the migrations to this step's D1 database.

```sh
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations --local
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
```

For the first deploy, create a git-ignored `.dev.vars.production` containing
only `BETTER_AUTH_SECRET` with a newly generated production value. Upload the
secret with the new Worker version.

```sh
npx cf deploy --secrets-file .dev.vars.production
```

On an existing Worker, enter a new secret in your own terminal when prompted.
Keep that secret stable across ordinary deploys.

```sh
npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-04 --type secret_text
npx cf deploy
```

Use the HTTPS origin plus `/mcp` in the client. An unauthenticated request
should give 401 and point at `/.well-known/oauth-protected-resource/mcp`.
The authorization-server metadata is at `/.well-known/oauth-authorization-server`.

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Fork sync, source and push | Source and migrations are in this folder. Fork synced and pushed. |
| Secrets | `.dev.vars.example` contains the placeholder. The real value belongs in an ignored file locally and a Worker secret in production. |
| OAuth, company selection and discovery | `src/auth.ts`, `src/auth-pages.ts`, `src/company-selection.ts`, and the two auth integration suites. |
| Per-user KV and admin tool | `src/notes-store.ts` and `src/tenant.ts`; tests cover cross-user/company tools and resources, demotion and removal. |
| Deploy, working Claude and working ChatGPT | Deployed, see Live check. Claude and ChatGPT are still to be tested. |
| Defence video and screenshots | Record the defence and capture `claude.png` and `chatgpt.png` showing sign-in and use of personal notes. |
| Live URL and reflection | Live URL above and reflection pending. |
| Tag and submission | Create `step-04-done` and update the form after verification. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 37 Worker tests passed. The suite includes PKCE through DCR and a CIMD exchange with a simulated client's signed assertion. The local Worker passed the HTTP discovery, signup,
company selection, consent, token exchange, notes lifecycle and member list
smoke test. I applied all three migrations with the local D1 CLI.
The production Vite build passed locally.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 5 tools listed. 4 of 4 calls passed across two sample companies.
- **Writes and background work:** 4 of 4 checks passed in a separate test company: note saved; note read back; another company cannot read it; note deleted.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

The verified OAuth access token supplies the user and company. The Worker
rechecks the membership and role in the primary D1 database on every MCP
request. A demoted admin loses admin access on the next call. A removed
member's token loses access to that company while a separate valid company
grant still works.

Every note key uses `org:<orgId>:user:<userId>:note:<noteId>`. Tool and
resource listing use the same prefix. Tests use a real note ID and try it
with another user in the same company, a different company, and the same
user under a different company grant. I disabled the shared resource-change
broadcast once notes became private. Clients can refresh the list to see
changes.

## Client support

In Claude, open **Customize → Connectors → Add → Custom connector** and
enter the Worker URL ending in `/mcp`. Enable the connector in a chat.
The same account connector is available in Claude Desktop.
[Claude connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

In ChatGPT on the web, open **Plugins → + → Add custom MCP server**.
Enter the same endpoint, select the authentication method for this step,
review the prompt, and create the plugin. Use `@` in chat to select it.
[ChatGPT custom MCP server instructions](https://developers.openai.com/api/docs/guides/custom-mcp-server)

For Claude and Claude Desktop choose **OAuth → Claude's OAuth client
(CIMD)**. In ChatGPT choose OAuth with automatic discovery and CIMD.
Both hosts can fall back to DCR. After choosing a company and approving
consent, create and read a sample note. Repeat from another account and
check the first note is unavailable. I verified the protocol locally
with simulated client identity. Live Claude and ChatGPT sign-in still
need checking, especially ChatGPT's fetch of public client metadata.
Optional enterprise SSO is pending an identity provider.

- [Better Auth MCP authorization](https://better-auth.com/docs/plugins/mcp)
- [Cloudflare secret commands](https://developers.cloudflare.com/cf/wrangler/reference/#secrets)
- [ChatGPT plugin OAuth](https://developers.openai.com/plugins/build/auth)

## Build findings

- **Finding:** A signed access token can fix the company for a grant while D1 still decides whether the user belongs to that company today.
- **Problem and fix:** A company's choice needs to survive login, selection and consent. I bound it to the PKCE challenge and tested two overlapping sign-ins in the same browser session.
- **Open question:** I want to trace this same verified company scope through a Postgres transaction.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
