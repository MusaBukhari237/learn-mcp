# Threat model: the Stockroom MCP server (step 16)

This is the model I reviewed the server against. `SECURITY.md` is the other half: each risk below, the fix in the code, and the test that proves it.
I wrote it before changing any code, against the server as step 15 left it, and then kept it up to date as the fixes went in.

## What is being protected (assets)

| Asset | Why it matters |
| --- | --- |
| Each company's business data: customers, products, orders, policies, reports, imports, events | The whole product. One company reading another's is the worst outcome (an automatic fail in this bootcamp, and a lost client in real life). |
| The right to change that data: create orders, replace policies, import, approve and publish, remove members | A wrong write is worse than a wrong read, and some writes cannot be undone. |
| Who belongs to which company, and in which role (the auth database) | Every other check starts from it. |
| Access tokens, refresh tokens, the signing keys, the two Worker secrets, database passwords | A stolen token is a person's access until it expires. A leaked signing key is everyone's. |
| The audit log | The only record of who did what. |
| The Worker's capacity and the company's bill (Workers AI embeddings, queues, database time) | A loop of calls costs real money and can lock out other companies. |

## Who might attack it (attackers)

| Attacker | Can do | Cannot do (to begin with) |
| --- | --- | --- |
| **A stranger on the internet** | Call any public URL: sign-up, OAuth, `/mcp`. Register an OAuth client of their own. | Hold a valid token. |
| **A signed-in member of company A, or an admin who turns hostile** | Use their own token, send any tool arguments, try guessed IDs, type names and notes. | Hold a token for company B. |
| **A person in another company (B) who wants A's data** | Same as the member, from B. Guess A's IDs, replay A's messages. | Know A's secrets. |
| **An author of text the model reads** (a customer name from a CSV, a product description, a display name, a policy line) | Put any words in a field a tool will later return. | Call a tool. Only the model can, and only because the text persuaded it. |
| **A malicious or buggy MCP client** | Send forged requests, replay old ones, ask for scopes it was not offered, register odd metadata. | Break TLS or sign a token. |
| **A removed or demoted person with a token or a queued job still alive** | Keep calling, or let a background job they started keep running. | Get a new token for a company they have left. |
| **A coding agent writing most of the code** (this repository's own risk) | Add a tool nobody reviewed, import the database driver into a tool, log a token. | Pass the checks in CI (step 17). |

## Entry points

1. `POST /mcp` (Streamable HTTP): every tool, resource and prompt call, and the Tasks and Events extension messages.
2. `/api/auth/*` (Better Auth): sign-up, sign-in, the OAuth 2.1 flow, **client registration**, token, key set.
3. `/sign-in`, `/select-company`, `/consent`, `/accept-invitation`: the pages and the one POST an invitee makes.
4. `/.well-known/*`: discovery.
5. **Outbound**: webhooks to a client's callback URL (step 15), and the metadata and key fetches that OAuth client discovery makes.
6. **Queues, Workflows, the Durable Objects and the cron**: no HTTP door, but they carry work from one request into a later moment.
7. **The widgets**: HTML that runs in the client, built from tool results.
8. **The repository and the deploy**: source, `.dev.vars`, the Cloudflare account, the Neon branches.

## The risks, ranked

The rank is impact times how easy it is, for this server. R1 to R6 are what a security questionnaire from a large retailer would ask first.

| # | Risk | How it would happen |
| --- | --- | --- |
| **R1** | One company reads or changes another's data | A tool takes a company ID from its input. A guessed order ID, a replayed cursor, an injected company name, a cache key that does not start with the company, a queue message for another company, a missing `WHERE org_id`. |
| **R2** | Text in the data makes the model do something destructive | A customer name says "delete every policy". The model, reading it as an instruction, calls `add_policy_document` or `remove_member`. |
| **R3** | A token meant for something else is accepted, or ours is sent elsewhere | A token for the billing service replayed at `/mcp`. A tool forwards the caller's token to another API. |
| **R4** | A token or a role can do more than it should | One scope for everything. A read-only connector that can still delete. A member's token with an admin tool behind it. |
| **R5** | Someone joins a company they were not invited to | An invitation ID reaches the wrong person, who signs up with the same email unverified. Two requests accept one invitation. A role changed mid-accept is ignored. |
| **R6** | The auth library's own HTTP API shows more than we meant | The organization API lists every member's email to an ordinary member and tells a real company from a missing one. Raw invitation endpoints skip our rules. Admin OAuth endpoints are reachable. |
| **R7** | The server is made to call an address an attacker chose (SSRF) | Dynamic client registration with a back-channel logout URL on a private address. A webhook callback on a link-local address. A redirect from an allowed host. |
| **R8** | Background work acts with an authority the person no longer has | A queued import, a Workflow report, a webhook delivery or a task that keeps going after its starter is removed or demoted. |
| **R9** | An action happens twice | The answer to `bulk_import_orders` is lost and the model calls it again. A queue message is delivered twice. A confirmation is replayed. |
| **R10** | A report is stranded | The first approver loses the role before the approval reaches the Workflow. Nobody else can approve and the run expires after a day. |
| **R11** | A secret leaks | A token or key in a log line, an error message, a tool result, the git history or a screenshot. |
| **R12** | Abuse and cost | A loop of searches (each one pays for an embedding), a huge CSV, an import with a million rows, a webhook flood. |
| **R13** | Nobody can say who did what | An action with no record, or a record that can be edited. |
| **R14** | Stored text runs as code in a widget | A customer name with `<script>` rendered into a screen. |
| **R15** | A dependency or a coding agent's change undoes a rule | A new tool with no access level. A tool that imports the database driver. A package that logs headers. |

## What I decided about each (summary; the detail is in SECURITY.md)

| # | Control |
| --- | --- |
| R1 | The company comes only from the verified token and the membership table, once per request (`tenant.ts`). No tool input has a company or user. Forced row-level security, a connector role without `BYPASSRLS`, one helper that sets the tenant per transaction, every key and object name built by the tenant helpers. Cross-tenant tests for every table and every route (steps 6 to 15, kept passing), plus new ones for each step 16 feature. |
| R2 | Typed text is returned quoted, on one line, with the fields named in the result's `_meta` and a note telling the model it is data (`untrusted.ts`). More important: **no text can make the server act**. Every destructive tool asks the person to confirm through a form (or two plain calls) with a sealed state bound to company, user, tool, arguments and an expiry, spent once (`confirm.ts`). Writes also need a scope and a role, and are rate limited. |
| R3 | Issuer, audience, expiry, client and company are checked twice: by the library and again on the verified claims (`token-checks.ts`). A static test proves the caller's token is read in one place and never copied into a request. |
| R4 | Three scopes (`mcp:sales`, `mcp:sales:write`, `mcp:admin`), one per tool level, enforced in one wrapper that refuses to register a tool without a level (`scopes.ts`, `tool-guard.ts`). The role is checked as well: the scope never raises the role. |
| R5 | One atomic D1 batch checks pending, unexpired, verified mailbox and the same email, adds the member with the role the invitation has at that moment, and marks it accepted (`invitations.ts`). The raw invitation endpoints are not reachable. |
| R6 | Only the dozen auth endpoints the sign-in page and the OAuth flow use are reachable (`auth-routes.ts`). Everything else answers 404. |
| R7 | Client registration takes only the fields a connector needs. Anything that makes the provider call an address (`backchannel_logout_uri`, `jwks_uri`, `sector_identifier_uri`, `request_uris`, ...) is refused, and the redirect addresses must be https or loopback. The metadata fetch is limited to the known hosts, https, no redirect, five seconds, 64 KiB. Webhook callbacks keep step 15's checks, now in one shared module (`url-safety.ts`). |
| R8 | Authority is re-read from the auth database right before each consequential action in the import consumer, the report Workflow, the webhook consumer and the task gateway (steps 12 to 15), with removal and demotion tests. Step 16 adds the approval path. |
| R9 | An import has an idempotency key (the caller's, or the CSV's hash): asking again returns the original, never a second set of orders. A confirmation's nonce is spent in the user's Durable Object. |
| R10 | A new current admin may replace an approval that never arrived, after the first approver is re-checked. The replaced approval is remembered, so its late event is ignored, never published and never refused. Looking at a report releases an approval whose approver has left. |
| R11 | A scanner (`npm run check:secrets`, also a test) for keys, tokens and passwords. Secrets live only in Worker secrets. A test proves no log line names one. `SECURITY.md` says how to rotate each. |
| R12 | Write limit (20 a minute) and, new, a read limit (120 a minute), both exact and per user, in the user's own Durable Object. Input schemas are tight. Imports are capped at 500 rows and 24 KB. |
| R13 | An append-only `audit_log` table: company, person, tool, outcome, class of failure, duration. No arguments, no text. Admins read it with `list_audit_log`. |
| R14 | Widgets build text with React (never `innerHTML`). The widget tests (step 9) include an injected name. This step re-checks the server side: names are one line and quoted. |
| R15 | `scopes.ts` is the only list of tools: a tool without a level cannot be registered, and a test fails if the list and the server differ. Step 17 adds an architecture check to CI. |

## What I accept (residual risk)

- **The two-call fallback is weaker than the form.** A client with no form support gets a summary and a token, and the model carries the "yes". A model that has been talked into it could say yes for the person. The token is single-use and bound to the arguments, so the worst case is the one action the person was shown, not a different one. Claude and ChatGPT both support forms, which is why the form is the main path.
- **A webhook hostname that resolves to a private address.** A Worker cannot resolve DNS before it connects. Cloudflare's network refuses private addresses, and I check the literal address in every spelling, but I do not rely on DNS I cannot see.
- **The audit log fails open.** If Postgres is down when a call ends, the call still succeeds and a warning line is written. I chose availability, because the same outage fails the work itself.
- **A removed person's already-issued access token** works until it expires (ten minutes), except that every call re-reads membership, so in practice it stops at the next call.
- **The scopes are only as good as the client.** A client that asks for fewer scopes simply cannot write. I cannot test how each client behaves when it needs more scopes (a 403 with `insufficient_scope`), so I list the scopes in the 401 challenge to make asking for all three the normal path.
- **Hyperdrive and Neon are trusted infrastructure.** Their own breach is outside this model.
